// D7078 part 1 (#7078) — agent capacity on the Team page (TM20 to TM30) and HQ's team
// capacity ceilings (SA38 to SA43), built to `design/incoming/Agent Engine Capacity Page.dc.html`
// and `HQ AI Agents Team Capacity Page.dc.html`. The rules are pure (`capacityModel.js`,
// `teamCapacityModel.js`); the components run against a stubbed fetch through the real
// clients. Every fixture is worked out by hand and names no real person; no test reads the clock.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/agent_capacity_screens_7078.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import {
  approveBody, approveResult, askedBy, blockedReason, capMax, capacityBody, capacityForm, costRows, declineCount, declineProblem,
  inForceLine, lanesOf, limitsOf, liveCounts, offeredOf, pausedAgentLines, perRunFooter, recruitRefusal, requestRow, saveRefusal,
  stepped, subAgentsOf, agoWord,
} from '../src/pages/team/capacityModel.js';
import { ceilingTeams, ceilingsChanged, ceilingsPayload, ceilingsView } from '../src/pages/hq/aiAgents/teamCapacityModel.js';
import EngineControl from '../src/pages/team/EngineControl.jsx';
import RecruitRequests from '../src/pages/team/RecruitRequests.jsx';
import TeamCapacity from '../src/pages/hq/aiAgents/TeamCapacity.jsx';

const h = React.createElement;
const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const refusal = (code, message, status) => json({ code, message }, status);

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
    calls, all, props, by: (id) => all(id)[0], text: (n) => text(n ?? document.body),
    press: async (n) => { assert.ok(n, 'no such node'); await act(async () => { await props(n).onClick?.({ preventDefault() {}, stopPropagation() {} }); }); await settle(); },
    change: async (n, value) => { assert.ok(n, 'no such node'); await act(async () => { props(n).onChange?.({ target: { value, checked: value } }); }); await settle(); },
    async unmount() { await act(async () => root.unmount()); globalThis.fetch = previous; restore(); },
  };
}

// An engine read as #7074 and #9454 answer it; HQ offers 40 elastic runs and 3 sub-agents (lanes 4), $2.00 per run.
const ENGINE = (over = {}) => ({
  engine: 'on', halted: false, scope_paused: false, max_parallel_runs: 2, autonomy: 'manual',
  capacity: {
    mode: 'fixed', elastic_max_runs: null, lanes_per_agent: 1, review_backlog_max: null, daily_runs_per_agent: null,
    offered: { elastic_max_runs: 40, lanes_per_agent: 4, per_run_microusd: 2_000_000 },
    in_force: { parallel_runs: 2, lanes_per_agent: 1, review_backlog: 5, daily_runs_per_agent: 20 },
    ...(over.capacity || {}),
  },
  live: { runs_now: 2, next_blocked: null, agents: [{ uid: 'a1', runs_now: 2, reserved_microusd: 4_000_000 }, { uid: 'a2', runs_now: 0, reserved_microusd: 0 }] },
  ...Object.fromEntries(Object.entries(over).filter(([k]) => k !== 'capacity')),
});
const NONE = { elastic_max_runs: null, lanes_per_agent: null, per_run_microusd: null };

test('B1: HQ offers first — elastic and sub-agents are offered only by HQ, and sub-agents are lanes − 1', () => {
  assert.deepEqual(offeredOf(ENGINE()), { elastic: 40, subAgents: 3, perRun: 2_000_000 });
  assert.deepEqual(offeredOf(ENGINE({ capacity: { offered: NONE } })), { elastic: null, subAgents: null, perRun: null });
  // A stored lane ceiling of 1 counts only the agent: it offers no sub-agent.
  assert.equal(offeredOf(ENGINE({ capacity: { offered: { ...NONE, lanes_per_agent: 1 } } })).subAgents, null);
  assert.equal(subAgentsOf(4), 3); assert.equal(subAgentsOf(1), 0); assert.equal(subAgentsOf(null), 0);
  assert.equal(lanesOf(0), 1); assert.equal(lanesOf(3), 4);
  const lim = limitsOf(offeredOf(ENGINE()));
  assert.deepEqual([lim.fixed, lim.elastic, lim.subAgents, lim.backlog, lim.daily], [{ min: 1, max: 5 }, { min: 1, max: 40 }, { min: 0, max: 3 }, { min: 1, max: 200 }, { min: 1, max: 1000 }]);
  assert.deepEqual(limitsOf(offeredOf(ENGINE({ capacity: { offered: NONE } }))).subAgents, { min: 0, max: 0 });
});

test('the capacity form: saved values, the defaults it stands for, steppers held at their bounds, and only what changed is sent', () => {
  const e = ENGINE({ capacity: { mode: 'elastic', elastic_max_runs: 12, lanes_per_agent: 3, review_backlog_max: 8, daily_runs_per_agent: null } });
  const saved = capacityForm(e);
  assert.deepEqual(saved, { mode: 'elastic', fixed: 2, elastic: 12, subAgents: 2, backlog: 8, daily: null });
  const off = offeredOf(e);
  assert.equal(stepped('fixed', 5, 1, off), 5, 'six at once is never offered');
  assert.equal(stepped('fixed', 1, -1, off), 1);
  assert.equal(stepped('elastic', 40, 1, off), 40, 'never above HQ’s ceiling');
  assert.equal(stepped('subAgents', 3, 1, off), 3);
  assert.equal(stepped('subAgents', 0, -1, off), 0);
  assert.equal(stepped('daily', null, 1, off), 21, 'a default steps from 20');
  assert.equal(stepped('backlog', null, -1, off), 4, 'a default steps from 5');
  assert.equal(stepped('backlog', 200, 1, off), 200);
  assert.deepEqual(capacityBody(saved, saved, off), { ok: true, body: {} });
  assert.deepEqual(capacityBody({ ...saved, subAgents: 3, backlog: 9, daily: 40 }, saved, off).body, { lanes_per_agent: 4, review_backlog_max: 9, daily_runs_per_agent: 40 });
  assert.deepEqual(capacityBody({ ...saved, elastic: null }, saved, off).body, { elastic_max_runs: null }, 'the platform’s most is null');
  assert.deepEqual(capacityBody({ ...saved, mode: 'fixed', fixed: 3 }, saved, off).body, { capacity_mode: 'fixed', max_parallel_runs: 3 });
  // Above HQ's ceiling, or a mode HQ does not offer, never leaves the page.
  assert.deepEqual(capacityBody({ ...saved, elastic: 48 }, saved, off), { ok: false, field: 'elastic', text: 'The most is 40.' });
  assert.deepEqual(capacityBody({ ...saved, subAgents: 4 }, saved, off), { ok: false, field: 'subAgents', text: 'The most is 3.' });
  const fixed = capacityForm(ENGINE({ capacity: { offered: NONE } }));
  assert.equal(capacityBody({ ...fixed, mode: 'elastic' }, fixed, offeredOf(ENGINE({ capacity: { offered: NONE } }))).field, 'mode');
  assert.match(capacityBody({ ...fixed, subAgents: 1 }, fixed, offeredOf(ENGINE({ capacity: { offered: NONE } }))).text, /^Sub-agents are not offered/);
  assert.equal(capacityBody({ ...saved, backlog: 201 }, saved, off).field, 'backlog');
  assert.equal(capacityBody({ ...saved, daily: 1001 }, saved, off).text, 'The most is 1,000.');
});

test('a save refusal is the board’s sentence: invalid_engine is "The most is [40]."', () => {
  const off = offeredOf(ENGINE());
  const worker = { code: 'invalid_engine', message: 'elastic_max_runs is a whole number from 1 to 40, or null for the platform\'s ceiling.' };
  assert.equal(saveRefusal(worker, off), 'The most is 40.');
  assert.equal(saveRefusal({ code: 'invalid_engine', message: 'invalid_engine' }, { elastic: 25 }), 'The most is 25.');
  assert.match(saveRefusal({ code: 'elastic_not_offered' }, off), /^Elastic capacity is not offered on the platform yet\./);
  assert.match(saveRefusal({ code: 'lanes_not_offered' }, off), /^Sub-agents are not offered on the platform yet\./);
});

test('In force now shows only when admission applies other than what was saved', () => {
  assert.equal(inForceLine(ENGINE()), null);
  const lowered = ENGINE({ capacity: { mode: 'elastic', elastic_max_runs: 12, lanes_per_agent: 3, review_backlog_max: 8, daily_runs_per_agent: 40,
    offered: { elastic_max_runs: 8, lanes_per_agent: 4, per_run_microusd: 2_000_000 }, in_force: { parallel_runs: 8, lanes_per_agent: 3, review_backlog: 8, daily_runs_per_agent: 40 } } });
  assert.equal(inForceLine(lowered), '8 at once (the platform’s most is now 8) · 2 sub-agents · stop at 8 · 40 runs per agent per UTC day');
});

test('TM21: each admission code is its own sentence with its one action; paused agents speak for themselves', () => {
  const e = ENGINE({ capacity: { in_force: { parallel_runs: 4, lanes_per_agent: 1, review_backlog: 5, daily_runs_per_agent: 20 } } });
  assert.equal(blockedReason(null, e), null);
  assert.deepEqual(blockedReason('scope_busy', e), { code: 'scope_busy', text: 'This team runs at most 4 at once.', action: 'capacity', label: 'Change how many at once' });
  assert.deepEqual(blockedReason('queue_full', e), { code: 'queue_full', text: '5 proposals wait for a decision. Decide one first.', action: 'approvals', label: 'Decide one first' });
  assert.equal(blockedReason('agent_busy', e).text, 'Every agent who could take it is working.');
  assert.equal(blockedReason('lane_budget', e).text, 'The agent’s monthly cap does not cover another sub-agent right now.');
  assert.equal(blockedReason('scope_paused', e).action, 'resume');
  assert.equal(blockedReason('engine_paused', e).text, 'Agents are paused on the platform.');
  assert.equal(blockedReason('platform_paused', e).text, 'Agents are paused on the platform.');
  assert.equal(blockedReason('compute_not_ready', e).text, 'The next ready task cannot start right now.', 'never the bare code');
  // Without the card's read (an approval's admission) the sentence carries no number it does not know.
  assert.equal(blockedReason('scope_busy', null).text, 'This team runs as many agents at once as it allows.');
  assert.deepEqual(liveCounts({ engine: ENGINE(), tasks: { tasks: [{ ready: true }, { ready: false }, { ready: true }] }, queue: { available: true, value: { counts: { proposed: { available: true, value: 2 } } } } }), { runs: '2', ready: '2', proposed: '2' });
  assert.deepEqual(liveCounts({ engine: { live: null }, tasks: null, queue: { available: true, value: { counts: { proposed: { available: false } } } } }), { runs: null, ready: null, proposed: null }, 'Not recorded, never 0');
  assert.deepEqual(liveCounts({ engine: ENGINE({ live: { runs_now: 0, next_blocked: null, agents: [] } }), tasks: { tasks: [] }, queue: { available: true, value: { counts: { proposed: { available: true, value: 0 } } } } }), { runs: '0', ready: '0', proposed: '0' }, 'a counted zero is a zero');
  const lines = pausedAgentLines([
    { uid: 'k', persona: { name: 'Kade' }, status: 'paused', paused_reason: 'cap', resumes_at: '2026-12-01' },
    { uid: 's', persona: { name: 'Seren' }, status: 'paused', paused_reason: 'daily_limit' },
    { uid: 'r', persona: { name: 'Ryssa' }, status: 'active' },
  ]);
  assert.deepEqual(lines.map((l) => l.text), ['Kade reached its monthly cap; it resumes on 1 Dec.', 'Seren reached today’s limit. An editor resumes it after midnight UTC; there is no automatic resume.']);
});

test('TM22: cap, spent, reserved by live runs and left; Not recorded never reads as $0; own assistants say so', () => {
  const agents = [
    { uid: 'a1', persona: { name: 'Aurel' }, status: 'active', monthly_cap_microusd: 40_000_000, month_spend: { available: true, value_microusd: 12_400_000 } },
    { uid: 'a2', persona: { name: 'Seren' }, status: 'active', monthly_cap_microusd: 25_000_000, month_spend: { available: false } },
    { uid: 'a3', persona: { name: 'Kade' }, status: 'paused', paused_reason: 'cap', resumes_at: '2026-12-01', monthly_cap_microusd: 30_000_000, month_spend: { available: true, value_microusd: 31_000_000 } },
    { uid: 'a4', source: 'mcp_client', status: 'active', first_name: 'Synthetic' },
    { uid: 'a5', persona: { name: 'Gone' }, status: 'removed' },
  ];
  const live = { agents: [{ uid: 'a1', runs_now: 2, reserved_microusd: 4_000_000 }, { uid: 'a2', runs_now: 0, reserved_microusd: 0 }, { uid: 'a3', runs_now: 0, reserved_microusd: 0 }] };
  const rows = costRows(agents, live);
  assert.deepEqual(rows.map((r) => r.uid), ['a1', 'a2', 'a3', 'a4'], 'a removed agent costs nothing now');
  assert.deepEqual([rows[0].cap, rows[0].spent, rows[0].reserved, rows[0].left, rows[0].note], ['$40.00', '$12.40', '$4.00', '$23.60', '2 live runs: the agent and 1 sub-agent.']);
  assert.deepEqual([rows[1].spent, rows[1].reserved, rows[1].left], ['Not recorded', '$0.00', 'Not recorded']);
  assert.deepEqual([rows[2].left, rows[2].leftNone, rows[2].note], ['$0.00', true, 'At its monthly cap · resumes 1 Dec'], 'over the cap is $0.00 left, never negative');
  assert.equal(rows[3].own, true);
  // The live block unreadable: every reservation and so every "left" is Not recorded.
  assert.deepEqual(costRows(agents.slice(0, 1), null).map((r) => [r.reserved, r.left]), [['Not recorded', 'Not recorded']]);
  assert.equal(perRunFooter({ perRun: 2_000_000 }), 'Each live run reserves up to the platform’s per-run ceiling ($2.00) until it settles.');
  assert.equal(perRunFooter({ perRun: null }), null, 'hidden until a team can read it');
});

test('TM24 to TM26: who asked, the plan’s title, who accepted, the waiting tasks, and decided rows', () => {
  const now = Date.parse('2026-11-30T12:00:00Z');
  assert.equal(askedBy({ asked_by: null }), 'Asked by Eadwyn');
  assert.equal(askedBy({ asked_by: { uid: 'x', persona: null } }), 'Asked by an agent');
  assert.equal(askedBy({ asked_by: { uid: 'x', persona: { name: 'Aurel' } } }), 'Asked by Aurel');
  const open = requestRow({ uid: 'r1', status: 'open', role: { name: 'Head of Finance' }, plan_title: 'Ship the runway model', asked_by: { persona: { name: 'Aurel' } }, requested_by: { name: 'Sample Person' },
    tasks: [{ uid: 't1', title: 'Build the model', module: 'finance' }, { uid: 't2', title: 'Board note', module: 'capital' }], modules: [{ key: 'finance', label: 'Finance' }], created_at: '2026-11-30 10:00:00' }, now);
  assert.deepEqual([open.pill, open.plan, open.accepted, open.filed, open.tasksLead, open.tasks.map((t) => t.module), open.decided],
    ['Open', 'for the plan Ship the runway model', 'Plan accepted by Sample Person', 'Filed 2 hours ago', '2 tasks wait:', ['Finance', 'Capital'], null]);
  const bare = requestRow({ uid: 'r2', status: 'open', role: { name: 'Clerk' }, plan_title: null, asked_by: null, requested_by: null, tasks: [], created_at: '2026-11-29T06:00:00Z' }, now);
  assert.deepEqual([bare.plan, bare.accepted, bare.tasksLead, bare.filed], [null, 'Plan accepted by: Not recorded', 'No tasks wait on it now.', 'Filed Yesterday']);
  const approved = requestRow({ uid: 'r3', status: 'approved', role: { name: 'Legal Drafter' }, decided_by: { name: 'Sample Person' }, decided_at: '2026-11-26T09:00:00Z', agent: { uid: 'ag', persona: { name: 'Elara' } }, tasks: [{ uid: 't', title: 'MSA', module: 'legal' }], created_at: '2026-11-20T00:00:00Z' }, now);
  assert.deepEqual([approved.pill, approved.decided, approved.added, approved.tasksLead, approved.filed], ['Approved', 'Approved by Sample Person · 26 Nov', 'Elara', 'On the request:', 'Filed 20 Nov']);
  const unknown = requestRow({ uid: 'r4', status: 'approved', role: { name: 'QA' }, decided_by: null, decided_at: '2026-11-21T00:00:00Z' }, now);
  assert.equal(unknown.decided, 'Approved by: Not recorded · 21 Nov');
  const declined = requestRow({ uid: 'r5', status: 'declined', role: { name: 'IR' }, decided_by: { name: 'Other Person' }, decided_at: '2026-11-25T00:00:00Z', decline_reason: ' A person writes them. ' }, now);
  assert.equal(declined.decided, 'Declined by Other Person · 25 Nov · “A person writes them.”');
  assert.equal(agoWord('2026-11-30T11:59:40Z', now), 'just now');
  assert.equal(agoWord('2026-11-30T11:15:00Z', now), '45 minutes ago');
});

test('TM25 and TM27B: the approve body, the persona’s maximum, the refusals in words, and the result', () => {
  const vesta = { key: 'vesta', name: 'Vesta', defaults: { max_cap_usd: 50 } };
  assert.equal(capMax(vesta), 50_000_000);
  assert.equal(capMax({ defaults: { max_cap_usd: null } }), null, 'no maximum shown when it has none');
  assert.deepEqual(approveBody({ model: 'm-a', cap: '40.00', name: ' Vesta  of Finance ' }, vesta).body, { model_id: 'm-a', monthly_cap_microusd: 40_000_000, persona_key: 'vesta', first_name: 'Vesta', last_name: 'of Finance' });
  assert.deepEqual(approveBody({ model: 'm-a', cap: '$12' }, null).body, { model_id: 'm-a', monthly_cap_microusd: 12_000_000 }, 'no persona, no name: neither is sent');
  assert.deepEqual(approveBody({ model: 'm-a', cap: '50.01' }, vesta), { ok: false, field: 'cap', text: 'At most $50.00, Vesta’s maximum.' });
  assert.equal(approveBody({ model: '', cap: '10' }, null).field, 'model');
  assert.equal(approveBody({ model: 'm', cap: '0' }, null).field, 'cap');
  assert.equal(approveBody({ model: 'm', cap: '1.234' }, null).field, 'cap');
  // The Worker's sentence first; a bare code gets the board's sentence.
  assert.equal(recruitRefusal({ code: 'cap_over_platform_max', message: 'The platform allows a monthly cap of at most $50.00 per agent.' }), 'The platform allows a monthly cap of at most $50.00 per agent.');
  assert.equal(recruitRefusal({ code: 'role_taken', message: 'role_taken' }), 'This team already has an agent in that role.');
  assert.equal(recruitRefusal({ code: 'recruit_decided' }), 'This request was already approved or declined.');
  assert.equal(recruitRefusal({ code: 'policy_unreadable' }), 'The platform’s AI policy could not be read, so the cap was not changed. Try again shortly.');
  assert.equal(recruitRefusal({ message: 'Failed to fetch' }), 'That did not go through. Your edits are kept. Try again.');
  const req = { role: { name: 'Head of Finance' }, tasks: [{ uid: 't1', title: 'Build the model' }, { uid: 't2', title: 'Reconcile' }, { uid: 't3', title: 'Board note' }] };
  const done = approveResult({ agent: { persona: { name: 'Vesta' } }, assigned: ['t1', 't2'], left_unassigned: ['t3'], admission: { ok: true } }, req);
  assert.deepEqual([done.joined, done.assignedLine, done.leftLine, done.start], ['Vesta joined the team as Head of Finance.', '2 tasks assigned to Vesta', '1 left unassigned: outside its modules, or taken meanwhile', { tone: 'ok', text: 'Started Build the model.' }]);
  assert.deepEqual(approveResult({ agent: { persona: { name: 'Vesta' } }, assigned: ['t1'], left_unassigned: [], admission: { ok: false, code: 'agent_busy' } }, req).start,
    { tone: 'amb', text: 'The first task did not start: Every agent who could take it is working.' });
  assert.equal(approveResult({ agent: { first_name: 'Sam' }, assigned: [], left_unassigned: [], admission: null }, req).start, null, 'no self-start, no line');
  assert.equal(declineProblem('x'.repeat(500)), null);
  assert.equal(declineProblem('x'.repeat(501)), 'A reason is at most 500 characters.');
  assert.equal(declineCount('x'.repeat(52)), '52 / 500');
});

test('SA38 to SA40: the ceilings as HQ reads them, the edit body (lanes = sub-agents + 1), and the teams at the ceiling', () => {
  const v = ceilingsView({ per_run_ceiling_microusd: 2_000_000, elastic_runs_ceiling: 40, lanes_ceiling: 4 });
  assert.deepEqual([v.perRunText, v.elasticText, v.subText, v.nothingOffered, v.runWarning], ['$2.00', '40', 'up to 3', false, false]);
  const unset = ceilingsView({ per_run_ceiling_microusd: null, elastic_runs_ceiling: null, lanes_ceiling: null });
  assert.deepEqual([unset.perRunText, unset.elasticText, unset.subText, unset.nothingOffered, unset.runWarning], ['Not recorded', 'Not offered', 'Not offered', true, true]);
  assert.equal(ceilingsView({ lanes_ceiling: 1 }).subText, 'Not offered: 0 sub-agents');
  const policy = { per_run_ceiling_microusd: 2_000_000, elastic_runs_ceiling: 40, lanes_ceiling: 4 };
  const why = 'Two teams at the ceiling this week.';
  assert.deepEqual(ceilingsPayload({ elastic: '60', sub: '3' }, why, policy), { ok: true, ceilings: { elastic_runs_ceiling: 60, lanes_ceiling: 4 }, reason: why });
  assert.deepEqual(ceilingsPayload({ elastic: '60', sub: '0' }, why, policy).ceilings, { elastic_runs_ceiling: 60, lanes_ceiling: 1 }, '0 sub-agents is stored as 1');
  assert.deepEqual(ceilingsPayload({ elasticStop: true, subStop: true }, why, policy).ceilings, { elastic_runs_ceiling: null, lanes_ceiling: null }, 'Stop offering sends null');
  assert.equal(ceilingsPayload({ elastic: '501', sub: '3' }, why, policy).field, 'elastic');
  assert.equal(ceilingsPayload({ elastic: '0', sub: '3' }, why, policy).field, 'elastic');
  assert.equal(ceilingsPayload({ elastic: '40', sub: '50' }, why, policy).field, 'sub');
  assert.deepEqual(ceilingsPayload({ elastic: '40', sub: '2' }, why, { ...policy, per_run_ceiling_microusd: null }), { ok: false, field: 'sub', code: 'lanes_need_run_ceiling', problem: 'Set the per-run ceiling first.' });
  assert.equal(ceilingsPayload({ elastic: '40', sub: '0' }, why, { ...policy, per_run_ceiling_microusd: null }).ok, true, 'no sub-agent needs no per-run ceiling');
  assert.equal(ceilingsPayload({ elastic: '40', sub: '3' }, 'short', policy).field, 'reason');
  assert.equal(ceilingsChanged({ elastic: '40', sub: '3' }, policy), false);
  assert.equal(ceilingsChanged({ elastic: '41', sub: '3' }, policy), true);
  const teams = ceilingTeams({ days: 30, teams: [{ scope_kind: 'company', scope_id: 1, scope_name: 'Sample Labs', times: 3, days: 2, last_day: '2026-11-28', ceiling: 40 }] });
  assert.deepEqual([teams.readable, teams.rows[0].name, teams.rows[0].line], [true, 'Sample Labs', '3 times on 2 days · last 2026-11-28 · at 40']);
  assert.equal(ceilingTeams(null).readable, false, 'unreadable is not an empty list');
  assert.deepEqual(ceilingTeams({ days: 30, teams: [] }).rows, []);
});

test('EngineControl: one Save sends every change; a refusal keeps the edits; the live line names why', async () => {
  let engine = ENGINE({ live: { runs_now: 2, next_blocked: 'queue_full', agents: [] } });
  let refuse = true;
  const m = await mount(h(EngineControl, { scope: 'project', id: 7, canManage: true }), [
    [/^GET .*\/engine$/, () => json(engine)],
    [/^GET .*\/tasks$/, () => json({ tasks: [{ uid: 't', ready: true }] })],
    [/^PUT .*\/engine$/, (_u, b) => (refuse ? refusal('invalid_engine', 'review_backlog_max is a whole number from 1 to 200, or null for the platform\'s 5.', 400) : json((engine = ENGINE({ capacity: { review_backlog_max: b.review_backlog_max } }))))],
  ]);
  try {
    assert.match(m.text(m.by('engine-live-blocked')), /The next task is not starting\. 5 proposals wait for a decision\. Decide one first\./);
    assert.equal(m.text(m.by('engine-live-ready')), '1');
    assert.equal(m.text(m.by('engine-live-proposed')), 'Not recorded', 'no queue read given: Not recorded, never 0');
    assert.equal(m.props(m.by('engine-save')).disabled, true, 'nothing to save yet');
    await m.press(m.by('engine-backlog-more'));
    await m.press(m.by('engine-backlog-more'));
    assert.equal(m.text(m.by('engine-backlog-value')), '7');
    assert.ok(m.by('engine-unsaved'));
    await m.press(m.by('engine-save'));
    assert.deepEqual(m.calls.filter((c) => c.method === 'PUT').map((c) => c.body), [{ review_backlog_max: 7 }]);
    assert.equal(m.text(m.by('engine-refused')), 'The most is 200.');
    assert.equal(m.text(m.by('engine-backlog-value')), '7', 'the edit is kept');
    refuse = false;
    await m.press(m.by('engine-save'));
    assert.equal(Boolean(m.by('engine-unsaved')), false, 'saved: the form is the read again');
    assert.equal(m.text(m.by('engine-backlog-value')), '7');
    assert.ok(m.by('engine-sub-stepper'), 'HQ offers sub-agents here');
  } finally { await m.unmount(); }
  const off = await mount(h(EngineControl, { scope: 'project', id: 7, canManage: true }), [[/^GET .*\/engine$/, () => json(ENGINE({ capacity: { offered: NONE } }))]]);
  try {
    assert.match(off.text(off.by('engine-sub-off')), /Not offered by the platform/);
    assert.equal(off.props(off.by('engine-mode-elastic')).disabled, true, 'Elastic is not offered');
  } finally { await off.unmount(); }
  const no = await mount(h(EngineControl, { scope: 'project', id: 7, teamName: 'Sample Labs' }), [[/^GET .*\/engine$/, () => refusal('not_member', 'Only members.', 403)]]);
  try { assert.match(no.text(no.by('engine-refused-read')), /Only the team’s members can see how its agents work\.Ask a manager of Sample Labs to add you\./); } finally { await no.unmount(); }
});

test('RecruitRequests: Approve sends the form and shows what was assigned; a refusal keeps the form; a reader gets no buttons', async () => {
  const req = { uid: 'r1', status: 'open', role: { key: 'cfo', name: 'Head of Finance' }, plan_title: 'Ship the runway model', asked_by: { uid: 'p', persona: { name: 'Aurel' } }, requested_by: null,
    tasks: [{ uid: 't1', title: 'Build the model', module: 'finance' }], modules: [{ key: 'finance', label: 'Finance' }], created_at: '2026-11-30T10:00:00Z' };
  let refuse = true;
  const m = await mount(h(RecruitRequests, { scope: 'project', id: 7, models: [{ id: 'm-a', label: 'Model A' }], now: Date.parse('2026-11-30T12:00:00Z') }), [
    [/^GET .*\/team-recruits\/project\/7\?status=open$/, () => json({ can_manage: true, requests: refuse ? [req] : [] })],
    [/^GET .*\/teams\/personas$/, () => json({ personas: [{ key: 'vesta', name: 'Vesta', defaults: { max_cap_usd: 50, start_cap_usd: 20, model: null } }] })],
    [/^POST .*\/team-recruits\/r1\/approve$/, () => (refuse ? refusal('model_not_offered', 'model_not_offered', 422)
      : json({ request: { ...req, status: 'approved' }, agent: { uid: 'ag', persona: { name: 'Vesta' } }, assigned: ['t1'], left_unassigned: [], admission: null }, 201))],
  ]);
  try {
    assert.match(m.text(m.by('recruit-line-r1')), /Asked by Aurel.*for the plan Ship the runway model.*Plan accepted by: Not recorded.*Filed 2 hours ago/);
    await m.press(m.by('recruit-approve-r1'));
    await m.change(m.by('recruit-model'), 'm-a');
    await m.change(m.by('recruit-persona'), 'vesta');
    assert.equal(m.text(m.by('recruit-cap-max')), 'At most $50.00, Vesta’s maximum.');
    await m.change(m.by('recruit-name'), 'Vesta Finance');
    await m.press(m.by('recruit-approve-submit'));
    assert.equal(m.text(m.by('recruit-approve-refused')), 'That model is not offered. Choose one from the list.');
    assert.equal(m.props(m.by('recruit-name')).value, 'Vesta Finance', 'edits kept');
    refuse = false;
    await m.press(m.by('recruit-approve-submit'));
    assert.deepEqual(m.calls.filter((c) => c.method === 'POST').at(-1).body, { model_id: 'm-a', monthly_cap_microusd: 20_000_000, persona_key: 'vesta', first_name: 'Vesta', last_name: 'Finance' });
    assert.equal(m.text(m.by('recruit-assigned')), '1 task assigned to Vesta', 'the result stays after the list re-reads');
    assert.ok(m.by('recruits-empty'));
  } finally { await m.unmount(); }
  const ro = await mount(h(RecruitRequests, { scope: 'project', id: 7, now: 0 }), [[/team-recruits/, () => json({ can_manage: false, requests: [req] })]]);
  try { assert.equal(Boolean(ro.by('recruit-approve-r1')), false); assert.ok(ro.by('recruits-reader')); } finally { await ro.unmount(); }
  const off = await mount(h(RecruitRequests, { scope: 'project', id: 7, now: 0 }), [[/team-recruits/, () => json({ error: 'team_agents_off' }, 404)]]);
  try { assert.equal(Boolean(off.by('recruit-requests')), false, 'team_agents_off: the block is not shown'); } finally { await off.unmount(); }
});

test('TeamCapacity: Edit saves lanes = sub-agents + 1 with the reason; lanes_need_run_ceiling links to Caps', async () => {
  const policy = { per_run_ceiling_microusd: null, elastic_runs_ceiling: 40, lanes_ceiling: null };
  const m = await mount(h(TeamCapacity, { policy, elasticCeiling: null }), [
    [/^PUT .*\/policy\/capacity$/, () => refusal('lanes_need_run_ceiling', 'Set the per-run ceiling first.', 409)],
  ]);
  try {
    assert.match(m.text(m.by('ceil-teams-unreadable')), /could not be read/);
    await m.press(m.by('policy-team-capacity-edit'));
    await m.change(m.by('ceil-elastic'), '60');
    await m.change(m.by('ceil-reason'), 'Two teams at the ceiling this week.');
    await m.press(m.by('ceil-save'));
    assert.deepEqual(m.calls.at(-1).body, { elastic_runs_ceiling: 60, lanes_ceiling: null, reason: 'Two teams at the ceiling this week.' });
    await m.change(m.by('ceil-sub-stop'), false);
    await m.change(m.by('ceil-sub'), '2');
    await m.press(m.by('ceil-save'));
    assert.ok(m.by('ceil-need-run'), 'refused before it is sent');
    assert.equal(m.calls.filter((c) => c.method === 'PUT').length, 1);
    assert.equal(m.props(m.by('ceil-sub')).value, '2', 'edits kept');
  } finally { await m.unmount(); }
});

test('the wiring: Settings, People and agents, and Policies draw the new pieces; the boards are on main', () => {
  assert.ok(read('frontend/src/pages/team/TeamAgentsPage.jsx').includes('<RecruitRequests '));
  assert.ok(read('frontend/src/pages/team/TeamSettingsTab.jsx').includes('queueBlock={queueBlock}'));
  assert.ok(read('frontend/src/pages/hq/aiAgents/PolicyControls.jsx').includes('<TeamCapacity '));
  assert.match(read('frontend/src/lib/api/adminAiAgents.js'), /setCapacity: \(ceilings, reason\) => request\('\/admin\/ai-agents\/policy\/capacity', \{ method: 'PUT'/);
  for (const f of ['Agent Engine Capacity Page.dc.html', 'HQ AI Agents Team Capacity Page.dc.html']) assert.ok(read(`design/incoming/${f}`).length > 1000, f);
});
