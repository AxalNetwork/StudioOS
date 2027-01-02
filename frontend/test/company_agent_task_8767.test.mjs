/** #8767 part 2: giving a company task to an agent, on the Team page's Tasks tab. */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import CompanyTasks from '../src/pages/team/CompanyTasks.jsx';
import { agentEngineApi } from '../src/lib/api/agentEngine.js';
import { teamAgentsApi } from '../src/lib/api/teamAgents.js';
import { mountContracts } from './_contracts_dom.mjs';

const UID = 'a'.repeat(32);
const AGENT = { uid: UID, first_name: 'Sample', status: 'active' };
const WORKS = [{ module: 'cap-table', label: 'Cap table', options: [{ key: 'draft:capital', label: 'Draft a capital plan' }] },
  { module: 'research', label: 'Research', options: [{ key: 'find:sources', label: 'Find sources' }] },
  { module: 'use-of-funds', label: 'Use of funds', options: [{ key: 'draft:capital', label: 'Draft a capital plan' }] }];
const ENGINE = { engine: 'on', halted: false, scope_paused: false };
const mount = (props = {}, query = `&agent=${UID}`) => mountContracts(React.createElement(CompanyTasks, { company: 'orchard', member: 3, agents: [AGENT],
  people: [{ uid: 'p2', name: 'Reviewer' }], canEdit: true, ...props }), '/account/companies/orchard/settings/team?tab=tasks' + query);
const wire = (t, { tasks = [], works = WORKS, engine = ENGINE } = {}) => {
  t.mock.method(agentEngineApi, 'tasks', async () => ({ tasks }));
  t.mock.method(agentEngineApi, 'engine', async () => engine);
  return {
    profile: t.mock.method(teamAgentsApi, 'agent', async () => ({ works })),
    create: t.mock.method(agentEngineApi, 'createTask', async () => ({ task: { uid: 't1' } })),
    start: t.mock.method(agentEngineApi, 'startTask', async () => ({ run: { uid: 'r1' } })),
  };
};
const submit = (ui) => act(async () => { await ui.props(ui.nodes().find(n => n.tagName === 'FORM')).onSubmit({ preventDefault() {} }); });
const button = (ui, label) => ui.nodes().find(n => n.tagName === 'BUTTON' && (n.childNodes.length ? n.childNodes.map(c => c.textContent).join('') : n.textContent) === label);
const fillAll = async (ui) => {
  await ui.fill('Task title', 'Runway analysis');
  await ui.fill('Area of work', 'cap-table');
  await ui.fill('What it proposes', 'draft:capital');
};

test('an agent task carries the area and proposal its rule book allows, and starts nothing', async t => {
  const api = wire(t);
  const ui = await mount();
  try {
    await ui.flush();
    await ui.fill('Task title', 'Runway analysis');
    assert.equal(ui.props(button(ui, 'Assign to Sample')).disabled, true, 'no area or proposal chosen yet');
    await submit(ui);
    assert.equal(api.create.mock.callCount(), 0, 'submitting with the keyboard is held the same way');
    await fillAll(ui);
    assert.equal(ui.props(button(ui, 'Assign to Sample')).disabled, false);
    await submit(ui); await ui.flush();
    assert.deepEqual(api.create.mock.calls[0].arguments, ['company', 'orchard', { title: 'Runway analysis', detail: '', due_at: null,
      module: 'cap-table', option: 'draft:capital', assignee: { kind: 'agent', uid: UID } }]);
    assert.match(ui.text(), /Task assigned to Sample/);
    assert.equal(api.start.mock.callCount(), 0);
  } finally { await ui.unmount(); }
});

test('changing the area clears the proposal chosen for the last one', async t => {
  const api = wire(t);
  const ui = await mount();
  try {
    await ui.flush(); await fillAll(ui);
    await ui.fill('Area of work', 'research');
    await submit(ui);
    assert.equal(api.create.mock.callCount(), 0);
    assert.match(ui.text(), /Find sources/);
    assert.doesNotMatch(ui.text(), /Draft a capital plan/);
    // Two areas may share an option key (a stage's options are on each of its areas): it is still chosen again.
    await ui.fill('Area of work', 'cap-table'); await ui.fill('What it proposes', 'draft:capital'); await ui.fill('Area of work', 'use-of-funds');
    await submit(ui);
    assert.equal(api.create.mock.callCount(), 0);
  } finally { await ui.unmount(); }
});

test('a refused assignment shows the Worker’s sentence and keeps the answers', async t => {
  const api = wire(t);
  api.create.mock.mockImplementation(async () => { throw Object.assign(new Error('That agent does not work in this module.'), { status: 422, code: 'module_not_allowed' }); });
  const ui = await mount();
  try {
    await ui.flush(); await fillAll(ui); await submit(ui); await ui.flush();
    assert.match(ui.text(), /That agent does not work in this module\./);
    const title = ui.nodes().find(n => n.tagName === 'INPUT' && ui.props(n).maxLength === 200);
    assert.equal(ui.props(title).value, 'Runway analysis');
  } finally { await ui.unmount(); }
});

for (const [what, agent, words] of [
  ['a paused agent', { ...AGENT, status: 'paused', paused_reason: 'cap' }, /Sample cannot take work now\. Reached its monthly cap/],
  ['an outside assistant', { ...AGENT, source: 'mcp_client' }, /runs on its own assistant/],
]) test(`${what} is not given a task, and the page says why`, async t => {
  const api = wire(t);
  const ui = await mount({ agents: [agent] });
  try {
    await ui.flush();
    assert.match(ui.text(), words);
    await ui.fill('Task title', 'Runway analysis');
    if (agent.status === 'paused') { await ui.fill('Area of work', 'cap-table'); await ui.fill('What it proposes', 'draft:capital'); }
    await submit(ui);
    assert.equal(api.create.mock.callCount(), 0);
  } finally { await ui.unmount(); }
});

test('unread work is not shown as no work', async t => {
  const api = wire(t);
  api.profile.mock.mockImplementation(async () => { throw Object.assign(new Error('x'), { status: 500 }); });
  const ui = await mount();
  try { await ui.flush(); assert.match(ui.text(), /What Sample may work on could not be read/); assert.doesNotMatch(ui.text(), /lists no work/); } finally { await ui.unmount(); }
});

test('a rule book with no work it can be given says so', async t => {
  wire(t, { works: [] });
  const ui = await mount();
  try { await ui.flush(); assert.match(ui.text(), /Sample’s rule book lists no work it can be given/); } finally { await ui.unmount(); }
});

test('an open agent task offers its start with the price first, to an editor only', async t => {
  const task = { uid: 't1', title: 'Runway', status: 'open', assignee: { kind: 'agent', agent: { uid: UID, first_name: 'Sample' } } };
  const api = wire(t, { tasks: [task], engine: { ...ENGINE, scope_paused: true } });
  t.mock.method(agentEngineApi, 'taskQuote', async () => ({ quote: { available: true, value_microusd: 40000 } }));
  let ui = await mount({}, '&task=t1');
  try {
    await ui.flush();
    assert.match(ui.text(), /Owner · Sample/);
    assert.match(ui.text(), /Holds up to \$0\.04/);
    assert.match(ui.text(), /Agents are paused on this team/);
    assert.equal(api.start.mock.callCount(), 0);
    await ui.click('Start · ~$0.04');
    assert.deepEqual(api.start.mock.calls[0].arguments, ['t1']);
  } finally { await ui.unmount(); }
  ui = await mount({ canEdit: false }, '&task=t1');
  try { await ui.flush(); assert.doesNotMatch(ui.text(), /Start this task/); } finally { await ui.unmount(); }
});
