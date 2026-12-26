import React, { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { agentEngineApi } from '../../lib/api/agentEngine.js';
import { teamAgentsApi } from '../../lib/api/teamAgents.js';
import { safeReadJSON, safeWriteJSON } from '../../lib/storage.js';
import { useEngineRead, CouldNotRead, Reading, Sentence } from './EngineParts.jsx';
import { EngineBanner, StartTask } from './EngineControl.jsx';
import { refusalSentence, taskStatusWord } from './engineModel.js';
import { agentName, pauseWords } from './teamModel.js';
import { BTN_PRIMARY, BTN_SECONDARY, FIELD } from './teamUi.jsx';

/**
 * #8767: a company's Team tasks, and giving one to a person or an agent. Assigning writes the task only. An agent's task
 * names the area and the kind of proposal its rule book allows (the Worker refuses any other), and starts from the task,
 * its price first. While the engine is off nothing can be assigned, and the brief stays on this device.
 */
export default function CompanyTasks({ company, member, agents, people, canEdit }) {
  const { search } = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(search);
  const requestedAgent = params.get('agent');
  const agent = agents.find(a => a.uid === requestedAgent && !a.project);
  const draftKey = `company-task:${company}:${member}:${requestedAgent || 'person'}`;
  const empty = { title: '', detail: '', person: '', due: '', module: '', option: '' };
  const [draft, setDraft] = useState(() => canEdit ? { ...empty, ...safeReadJSON(draftKey, empty) } : empty);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const read = useEngineRead(() => agentEngineApi.tasks('company', company), [company], 'team:company-tasks');
  const profile = useEngineRead(async () => (canEdit && agent ? teamAgentsApi.agent(agent.uid) : null), [canEdit, agent?.uid], 'team:company-task-agent');
  const works = Array.isArray(profile.data?.works) ? profile.data.works : null;
  // A draft kept from before a rule book changed may name work the agent no longer does: it reads as not chosen.
  const area = works?.find(w => w.module === draft.module) || null;
  const option = area?.options.find(o => o.key === draft.option) || null;
  const outside = agent?.source === 'mcp_client';
  const paused = agent && agent.status && agent.status !== 'active' ? (pauseWords(agent)?.reason || 'Not working on this team right now.') : null;
  const name = agent ? agentName(agent) : null;
  const selected = read.data?.tasks?.find(t => t.uid === params.get('task'));
  const set = (key, value) => { setDraft(d => ({ ...d, [key]: value })); setNotice(''); };
  const saveLocal = () => setNotice(safeWriteJSON(draftKey, draft) ? 'Draft saved on this device.' : 'This device could not save the draft. Keep this page open.');
  const forget = () => {
    if (!safeWriteJSON(draftKey, null)) { setNotice('The saved draft could not be deleted.'); return; }
    setDraft(empty); setNotice('Draft deleted.');
  };
  const canAssign = read.status === 'ready' && !!draft.title.trim()
    && (requestedAgent ? !!agent && !outside && !paused && !!option : !!draft.person);
  const assign = async () => {
    if (busy || !canEdit || !canAssign) return;
    setBusy(true);
    try {
      const r = await agentEngineApi.createTask('company', company, { title: draft.title.trim(), detail: draft.detail, due_at: draft.due || null,
        ...(agent ? { module: area.module, option: option.key, assignee: { kind: 'agent', uid: agent.uid } } : { assignee: { kind: 'person', uid: draft.person } }) });
      safeWriteJSON(draftKey, null); setDraft(empty);
      setNotice(agent ? `Task assigned to ${name}. See when it starts under the task.` : 'Task assigned.');
      if (r?.task?.uid) { const next = new URLSearchParams(search); next.set('task', r.task.uid); navigate('?' + next, { replace: true }); }
      read.reload();
    } catch (error) { setNotice(refusalSentence(error, 'The task could not be assigned. Your answers are still here.')); }
    finally { setBusy(false); }
  };
  const agentTask = selected?.assignee?.agent || null;
  return <section className="space-y-3 rounded-xl border p-4 dark:border-gray-700" aria-label="Company tasks">
    <h2 className="font-bold">Company tasks</h2>
    {read.status === 'loading' && <Reading />}
    {read.status === 'error' && <CouldNotRead text="Company tasks could not be read." onRetry={read.reload} />}
    {read.status === 'refused' && <p role="status">Your seat cannot read company tasks.</p>}
    {read.status === 'off' && <p role="status">Axal switches the agent engine on for the platform. Team editors can prepare a draft on this device. Nothing is sent, run or charged. When tasks are available, you choose whether to assign it.</p>}
    {read.status === 'ready' && <EngineBanner scope="company" id={company} />}
    {read.status === 'ready' && (read.data.tasks.length ? <ul>{read.data.tasks.map(t => {
      const next = new URLSearchParams(search); next.set('task', t.uid);
      return <li key={t.uid}><Link className="underline" to={'?' + next}>{t.title}</Link> · {taskStatusWord(t.status)}</li>;
    })}</ul> : <p>No company tasks.</p>)}
    {selected && <section aria-label="Selected task" className="space-y-2"><h3>{selected.title}</h3><p>{selected.detail}</p><p>Owner · {selected.assignee?.person?.name || (agentTask ? agentName(agentTask) : 'Unassigned')}</p>{selected.due_at && <p>Due · {selected.due_at}</p>}
      {canEdit && agentTask && selected.status === 'open' && <StartTask key={selected.uid} task={selected} agentName={agentName(agentTask)} onStarted={read.reload} />}
    </section>}
    {!canEdit && <p>Read only. A company editor can assign work.</p>}
    {requestedAgent && !agent && <p role="status">The selected agent could not be read on this company’s roster.</p>}
    {canEdit && (!requestedAgent || agent) && ['off', 'ready'].includes(read.status) && <form className="grid max-w-lg gap-3" onSubmit={e => { e.preventDefault(); assign(); }}>
      <h3 className="font-semibold">{agent ? (read.status === 'ready' ? `Assign a task to ${name}` : 'Prepare an agent task') : 'Assign a task'}</h3>
      {agent ? <p>{read.status === 'ready' ? `Assigning creates the task. ${name} proposes; a person decides.` : `For ${name}. Save the brief on this device for review.`}</p> : <label>Team member<select className={FIELD} value={draft.person} onChange={e => set('person', e.target.value)}>
        <option value="">Choose a team member</option>{people.filter(p => p.uid).map(p => <option key={p.uid} value={p.uid}>{p.name}</option>)}
      </select></label>}
      {agent && outside && <Sentence tone="amb" testId="company-task-outside">This agent runs on its own assistant. Ask it there; its proposals wait for a person here.</Sentence>}
      {agent && !outside && paused && <Sentence tone="amb" testId="company-task-paused">{`${name} cannot take work now. ${paused}`}</Sentence>}
      {agent && !outside && profile.status === 'loading' && <Reading />}
      {agent && !outside && ['error', 'refused', 'off'].includes(profile.status) && <CouldNotRead text={`What ${name} may work on could not be read.`} second="The brief can still be saved on this device." onRetry={profile.reload} testId="company-task-works-error" />}
      {agent && !outside && profile.status === 'ready' && !works?.length && <Sentence tone="amb" testId="company-task-no-work">{`${name}’s rule book lists no work it can be given. An editor changes it under Roles.`}</Sentence>}
      {agent && !outside && works?.length ? <>
        <label>Area of work<select className={FIELD} value={area?.module || ''} onChange={e => { const v = e.target.value; setDraft(d => ({ ...d, module: v, option: '' })); setNotice(''); }}>
          <option value="">Choose an area</option>{works.map(w => <option key={w.module} value={w.module}>{w.label}</option>)}
        </select></label>
        <label>What it proposes<select className={FIELD} value={option?.key || ''} disabled={!area} onChange={e => set('option', e.target.value)}>
          <option value="">{area ? 'Choose one' : 'Choose an area first'}</option>{(area?.options || []).map(o => <option key={o.key} value={o.key}>{o.label}</option>)}
        </select></label>
      </> : null}
      <label>Task title<input className={FIELD} value={draft.title} maxLength={200} onChange={e => set('title', e.target.value)} /></label>
      <label>Expected deliverable<textarea className="block w-full rounded border p-2 dark:bg-gray-900" value={draft.detail} onChange={e => set('detail', e.target.value)} /></label>
      <label>Due date<input className={FIELD} type="date" value={draft.due} onChange={e => set('due', e.target.value)} /></label>
      <div className="flex flex-wrap gap-2">
        <button className={BTN_SECONDARY} type="button" onClick={saveLocal} disabled={busy || !draft.title.trim()}>Save draft on this device</button>
        <button className={BTN_SECONDARY} type="button" onClick={forget} disabled={busy}>Delete draft</button>
        {read.status === 'ready' && !outside && <button className={BTN_PRIMARY} disabled={busy || !canAssign}>{busy ? 'Assigning…' : agent ? `Assign to ${name}` : 'Assign to team member'}</button>}
      </div>
    </form>}
    {notice && <p role="status">{notice}</p>}
  </section>;
}
