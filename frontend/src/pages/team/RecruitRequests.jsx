import React, { useCallback, useEffect, useState } from 'react';
import { Sheet } from '../../ui';
import { teamRecruitsApi } from '../../lib/api/teamRecruits.js';
import { reportError } from '../../lib/log';
import * as agents from './agentsAdapter.js';
import { CouldNotRead, Sentence } from './EngineParts.jsx';
import { readFailure } from './engineModel.js';
import { BTN_DANGER, BTN_PRIMARY, BTN_SECONDARY, FIELD, MUTED } from './teamUi.jsx';
import {
  approveBody, approveResult, capMax, declineCount, declineProblem, openCount, recruitRefusal, requestRow,
} from './capacityModel.js';
import { money } from './teamModel.js';

/**
 * D7078 part 1 (#7078, TM24 to TM28; D7075's routes): "Requests for an agent" on Team ›
 * People and agents, under the agents card. A plan a person accepted asked for a role this
 * team has no agent for; each request shows the role, who asked (the planning agent's
 * persona, "an agent", or Eadwyn), the plan's title (D9454's `plan_title`, hidden when it
 * was not found), who accepted the plan, the waiting tasks with their module and when it
 * was filed. Open / All. A manager approves (a 640 sheet: the add-an-agent form with the
 * role locked, model, monthly cap with the chosen persona's maximum, optional persona and
 * name; then which tasks were assigned or left, and whether the first one started) or
 * declines (a 520 sheet, an optional reason of up to 500 characters). A reader sees the
 * rows without buttons. `team_agents_off` draws nothing. Every refusal is the Worker's
 * sentence first; the form keeps its edits.
 */
const CARD = 'flex flex-col gap-1 rounded-axal-lg border border-axal-hairline bg-white px-4 py-4 md:px-[18px] dark:border-gray-700 dark:bg-gray-900';
const PILL = {
  Open: 'bg-axal-lavender text-axal-violet-deep dark:bg-violet-900/30 dark:text-violet-200',
  Approved: 'bg-emerald-50 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-200',
  Declined: 'bg-axal-ground text-axal-muted dark:bg-gray-800 dark:text-gray-300',
};
const LABEL = 'flex flex-col gap-1.5 text-[13px] font-semibold text-axal-ink dark:text-gray-100';

function Toggle({ on, count, onPick }) {
  return (
    <div role="radiogroup" aria-label="Show" className="inline-flex gap-[3px] rounded-[9px] border border-gray-300 bg-axal-ground p-[3px] dark:border-gray-600 dark:bg-gray-800">
      {[['open', 'Open'], ['all', 'All']].map(([k, t]) => (
        <button key={k} type="button" role="radio" aria-checked={on === k} onClick={() => onPick(k)} data-testid={`recruits-show-${k}`}
          className={`inline-flex min-h-11 items-center rounded-[7px] px-3 text-[12.5px] md:min-h-7 ${on === k ? 'bg-white font-bold text-axal-ink shadow-sm dark:bg-gray-900 dark:text-gray-100' : 'font-semibold text-axal-body dark:text-gray-300'}`}>
          {t}{k === 'open' && count != null ? <span className="ml-1.5 font-mono text-[11px] text-axal-muted dark:text-gray-400">{count}</span> : null}
        </button>
      ))}
    </div>
  );
}

function RequestRow({ r, canManage, onApprove, onDecline }) {
  return (
    <div className="flex flex-col gap-3 border-t border-axal-hairline py-3.5 md:flex-row md:items-start md:gap-4 dark:border-gray-800" data-testid={`recruit-${r.uid}`} data-status={r.status}>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <b className="text-[14.5px] font-extrabold text-axal-ink dark:text-gray-100">{r.role}</b>
          <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11.5px] font-semibold ${PILL[r.pill]}`}>{r.pill}</span>
        </div>
        <p className="m-0 flex flex-col gap-0.5 text-[12.5px] text-axal-body md:flex-row md:flex-wrap md:items-center md:gap-x-2.5 dark:text-gray-300" data-testid={`recruit-line-${r.uid}`}>
          <span>{r.asked}</span>
          {r.plan ? <><span aria-hidden="true" className="hidden text-axal-faint md:inline dark:text-gray-600">·</span><span data-testid={`recruit-plan-${r.uid}`}>{r.plan}</span></> : null}
          <span aria-hidden="true" className="hidden text-axal-faint md:inline dark:text-gray-600">·</span><span>{r.accepted}</span>
          <span aria-hidden="true" className="hidden text-axal-faint md:inline dark:text-gray-600">·</span><span className="text-axal-muted dark:text-gray-400">{r.filed}</span>
        </p>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[12px] text-axal-muted dark:text-gray-400">{r.tasksLead}</span>
          {r.tasks.map((t) => (
            <span key={t.uid} className="inline-flex min-h-[26px] items-center gap-1.5 rounded-full border border-gray-300 bg-white px-2.5 text-[12.5px] text-axal-ink dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100">
              {t.title}<span className="font-mono text-[11px] text-axal-muted dark:text-gray-400">{t.module}</span>
            </span>
          ))}
        </div>
        {r.decided ? <p className="m-0 text-[12.5px] text-axal-body dark:text-gray-300" data-testid={`recruit-decided-${r.uid}`}>{r.decided}{r.added ? ` · added ${r.added}` : ''}</p> : null}
      </div>
      {r.status === 'open' && canManage ? (
        <div className="flex flex-none gap-2">
          <button type="button" className={`${BTN_SECONDARY} min-h-11 flex-1 md:min-h-0 md:flex-none`} onClick={() => onDecline(r.uid)} data-testid={`recruit-decline-${r.uid}`}>Decline</button>
          <button type="button" className={`${BTN_PRIMARY} min-h-11 flex-1 md:min-h-0 md:flex-none`} onClick={() => onApprove(r.uid)} data-testid={`recruit-approve-${r.uid}`}>Approve</button>
        </div>
      ) : null}
    </div>
  );
}

/** TM25: Approve, the add-an-agent form with the role locked; then its result. */
function ApproveSheet({ request, models, onClose, onDone }) {
  const [personas, setPersonas] = useState(null);
  const [form, setForm] = useState({ model: '', cap: '', persona: '', name: '' });
  const [problem, setProblem] = useState(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  useEffect(() => { let alive = true; agents.personas().then((b) => { if (alive) setPersonas(b); }); return () => { alive = false; }; }, []);
  const offered = (Array.isArray(models) ? models : []).filter((m) => m && !m.plan_locked);
  const list = personas?.available ? (personas.value?.personas || []) : [];
  const persona = list.find((p) => p.key === form.persona) || null;
  const max = capMax(persona);
  const roleName = request.role?.name || 'the role';
  const asker = request.asked_by?.persona?.name || (request.asked_by ? 'an agent' : 'Eadwyn');
  const set = (patch) => { setForm((f) => ({ ...f, ...patch })); setProblem(null); };
  const pickPersona = (key) => {
    const p = list.find((x) => x.key === key) || null;
    set({ persona: key, ...(p?.defaults?.model && !form.model ? { model: p.defaults.model } : {}), ...(p?.defaults?.start_cap_usd && !form.cap ? { cap: Number(p.defaults.start_cap_usd).toFixed(2) } : {}) });
  };
  const submit = async () => {
    const b = approveBody(form, persona);
    if (!b.ok) { setProblem({ field: b.field, text: b.text }); return; }
    setBusy(true); setProblem(null);
    try {
      const out = await teamRecruitsApi.approve(request.uid, b.body);
      setResult(approveResult(out, request));
      onDone?.(true);
    } catch (e) {
      setProblem({ text: recruitRefusal(e) });
      reportError('team-recruits:approve', e);
      if (String(e?.code || '') === 'recruit_decided') onDone?.(false);
    } finally { setBusy(false); }
  };
  return (
    <Sheet title="Add an agent for this request" sub={`The role comes from ${asker}’s request. You become its sponsor.`} width={640} phone="sheet" onClose={onClose} testId="recruit-approve-sheet"
      footer={result ? (
        <div className="flex justify-end"><button type="button" className={`${BTN_PRIMARY} min-h-11 md:min-h-0`} onClick={onClose} data-testid="recruit-approve-done">Done</button></div>
      ) : (
        <div className="flex justify-end gap-2">
          <button type="button" className={`${BTN_SECONDARY} min-h-11 flex-1 md:min-h-0 md:flex-none`} onClick={onClose}>Cancel</button>
          <button type="button" className={`${BTN_PRIMARY} min-h-11 flex-1 md:min-h-0 md:flex-none`} disabled={busy} onClick={submit} data-testid="recruit-approve-submit">{busy ? 'Adding…' : 'Add the agent'}</button>
        </div>
      )}>
      {result ? (
        <div className="flex flex-col gap-3.5 px-5 py-5" data-testid="recruit-approve-result">
          <Sentence tone="ok">{result.joined}</Sentence>
          <div className="flex flex-col gap-1">
            <b className="text-[13.5px] text-axal-ink dark:text-gray-100" data-testid="recruit-assigned">{result.assignedLine}</b>
            <ul className="m-0 list-none p-0">{result.assigned.map((t) => <li key={t.uid} className="flex items-center gap-2.5 border-t border-axal-hairline py-2 text-[13px] text-axal-ink dark:border-gray-800 dark:text-gray-100"><span aria-hidden="true" className="text-emerald-600 dark:text-emerald-400">✓</span>{t.title}</li>)}</ul>
          </div>
          {result.leftLine ? (
            <div className="flex flex-col gap-1">
              <b className="text-[13.5px] text-axal-ink dark:text-gray-100" data-testid="recruit-left">{result.leftLine}</b>
              <ul className="m-0 list-none p-0">{result.left.map((t) => <li key={t.uid} className="flex items-center gap-2.5 border-t border-axal-hairline py-2 text-[13px] text-axal-ink dark:border-gray-800 dark:text-gray-100"><span aria-hidden="true" className="text-axal-muted">○</span>{t.title}</li>)}</ul>
            </div>
          ) : null}
          {result.start ? <Sentence tone={result.start.tone} testId="recruit-started">{result.start.text}</Sentence> : null}
          <span className={MUTED}>Each task opens on Work. The agent’s page holds its tools and skills.</span>
        </div>
      ) : (
        <div className="flex flex-col gap-4 px-5 py-5" data-testid="recruit-approve-form">
          <label className={LABEL}>Role
            <span className={`${FIELD} flex items-center justify-between bg-axal-ground text-axal-body dark:bg-gray-800 dark:text-gray-300`} aria-readonly="true">{roleName}<span aria-hidden="true">🔒</span></span>
            <span className={`${MUTED} font-normal`}>From the request. It cannot be changed here.</span>
          </label>
          <label className={LABEL}>Model
            <select className={`${FIELD} min-h-11`} value={form.model} onChange={(e) => set({ model: e.target.value })} data-testid="recruit-model">
              <option value="">Choose a model</option>
              {offered.map((m) => <option key={m.id} value={m.id}>{m.label || m.id}</option>)}
            </select>
            <span className={`${MUTED} font-normal`}>The models this team is offered.</span>
          </label>
          <label className={LABEL}>Monthly cap (USD)
            <input className={`${FIELD} min-h-11 font-mono ${problem?.field === 'cap' ? 'border-red-400 dark:border-red-700' : ''}`} inputMode="decimal" placeholder="40.00" value={form.cap} onChange={(e) => set({ cap: e.target.value })} data-testid="recruit-cap" />
            <span className={`${MUTED} font-normal`} data-testid="recruit-cap-max">{persona ? (max != null ? `At most ${money(max)}, ${persona.name}’s maximum.` : 'This agent has no maximum.') : 'Choose an agent to see its maximum, if it has one.'}</span>
          </label>
          <label className={LABEL}><span>Agent <span className="font-medium text-axal-muted dark:text-gray-400">· optional</span></span>
            <select className={`${FIELD} min-h-11`} value={form.persona} onChange={(e) => pickPersona(e.target.value)} data-testid="recruit-persona" disabled={personas === null}>
              <option value="">{personas === null ? 'Reading the agents…' : personas.available ? 'None · an agent without a persona' : 'The agents could not be read'}</option>
              {list.map((p) => <option key={p.key} value={p.key} disabled={!!p.on_team}>{p.name}</option>)}
            </select>
          </label>
          <label className={LABEL}><span>Name <span className="font-medium text-axal-muted dark:text-gray-400">· optional</span></span>
            <input className={`${FIELD} min-h-11`} value={form.name} onChange={(e) => set({ name: e.target.value })} data-testid="recruit-name" />
          </label>
          <span className={MUTED}>Add tools and skills on the agent’s page after.</span>
          {problem ? <Sentence testId="recruit-approve-refused">{problem.text}</Sentence> : null}
        </div>
      )}
    </Sheet>
  );
}

/** TM26: Decline, with an optional reason. */
function DeclineSheet({ request, row, onClose, onDone }) {
  const [reason, setReason] = useState('');
  const [said, setSaid] = useState(null);
  const [busy, setBusy] = useState(false);
  const over = declineProblem(reason);
  const submit = async () => {
    if (over) { setSaid(over); return; }
    setBusy(true); setSaid(null);
    try { await teamRecruitsApi.decline(request.uid, reason.trim() || null); onDone?.(true); } catch (e) {
      setSaid(recruitRefusal(e)); reportError('team-recruits:decline', e);
      if (String(e?.code || '') === 'recruit_decided') onDone?.(false);
    } finally { setBusy(false); }
  };
  return (
    <Sheet title="Decline this request?" width={520} phone="sheet" onClose={onClose} testId="recruit-decline-sheet"
      footer={(
        <div className="flex justify-end gap-2">
          <button type="button" className={`${BTN_SECONDARY} min-h-11 flex-1 md:min-h-0 md:flex-none`} onClick={onClose}>Cancel</button>
          <button type="button" className={`${BTN_DANGER} min-h-11 flex-1 md:min-h-0 md:flex-none`} disabled={busy} onClick={submit} data-testid="recruit-decline-submit">{busy ? 'Declining…' : 'Decline'}</button>
        </div>
      )}>
      <div className="flex flex-col gap-3.5 px-5 py-5">
        <p className="m-0 text-[13.5px] leading-[1.5] text-axal-body dark:text-gray-300">Decline <b className="text-axal-ink dark:text-gray-100">{row.role}</b>, {row.asked.replace(/^Asked/, 'asked')}{row.plan ? ` ${row.plan}` : ''}.</p>
        <label className={LABEL}><span>Reason <span className="font-medium text-axal-muted dark:text-gray-400">· optional</span></span>
          <textarea rows={4} className={`${FIELD} h-auto min-h-[96px] py-2 ${over ? 'border-red-400 dark:border-red-700' : ''}`} placeholder="Why not? The planning agent and the team read it." value={reason} onChange={(e) => { setReason(e.target.value); setSaid(null); }} data-testid="recruit-decline-reason" />
          <span className={`self-end font-mono text-[11.5px] font-normal ${over ? 'text-axal-destructive dark:text-red-300' : 'text-axal-muted dark:text-gray-400'}`} data-testid="recruit-decline-count">{declineCount(reason)}</span>
        </label>
        {said ? <Sentence testId="recruit-decline-refused">{said}</Sentence> : null}
        <span className={MUTED}>The tasks stay unassigned and say why on their timeline.</span>
      </div>
    </Sheet>
  );
}

export default function RecruitRequests({ scope, id, teamName = 'this team', models, onAdded, onOpenGoals, now = Date.now() }) {
  const [show, setShow] = useState('open');
  const [state, setState] = useState({ status: 'loading', data: null });
  const [sheet, setSheet] = useState(null);
  const load = useCallback(async () => {
    setState((s) => ({ status: 'loading', data: s.data }));
    try { setState({ status: 'ready', data: await teamRecruitsApi.list(scope, id, { status: show }) }); } catch (e) {
      const status = readFailure(e);
      if (status === 'error') reportError('team-recruits:list', e);
      setState({ status, data: null });
    }
  }, [scope, id, show]);
  useEffect(() => { load(); }, [load]);
  if (state.status === 'off') return null;
  const list = Array.isArray(state.data?.requests) ? state.data.requests : [];
  const canManage = state.data?.can_manage === true;
  // The sheet holds its own copy of the request: after a decision the list re-reads and the row may leave Open.
  const target = sheet?.request || null;
  const after = (closeSheet) => { load(); if (closeSheet) setSheet(null); };
  return (
    <section className={CARD} aria-label="Requests for an agent" data-testid="recruit-requests" data-state={state.status}>
      <div className="mb-2 flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 className="m-0 text-[15px] font-extrabold text-axal-ink dark:text-gray-100">Requests for an agent</h2>
          <p className={`m-0 ${MUTED}`}>When an accepted plan needs a role this team has no agent for, the planning agent asks here. A manager approves or declines.</p>
        </div>
        {state.status !== 'refused' ? <Toggle on={show} count={show === 'open' && state.status === 'ready' ? openCount(list) : null} onPick={setShow} /> : null}
      </div>
      {state.status === 'loading' ? (
        <div role="status" aria-label="Reading" data-testid="recruits-loading" className="flex flex-col">
          {[0, 1].map((i) => <div key={i} className="flex flex-col gap-2 border-t border-axal-hairline py-3.5 dark:border-gray-800"><span className="block h-3.5 w-[30%] animate-pulse rounded bg-axal-ground dark:bg-gray-800" /><span className="block h-3 w-[70%] animate-pulse rounded bg-axal-ground dark:bg-gray-800" /></div>)}
          <span className={MUTED}>Reading…</span>
        </div>
      ) : null}
      {state.status === 'error' ? <CouldNotRead text="The requests could not be read." second="The agents card still works." onRetry={load} testId="recruits-unreadable" /> : null}
      {state.status === 'refused' ? (
        <div className="flex flex-col gap-1.5 py-2.5" data-testid="recruits-refused">
          <b className="text-[14px] text-axal-ink dark:text-gray-100">Only the team can see its requests.</b>
          <span className={MUTED}>Ask a manager of {teamName} to add you.</span>
        </div>
      ) : null}
      {state.status === 'ready' && !list.length ? (
        <div className="flex flex-col items-start gap-2.5 border-t border-axal-hairline py-4 dark:border-gray-800" data-testid="recruits-empty">
          <b className="text-[14px] text-axal-ink dark:text-gray-100">No requests.</b>
          <span className={`${MUTED} max-w-[620px]`}>When an accepted plan needs a role this team has no agent for, the request appears here.</span>
          {onOpenGoals ? <button type="button" className={`${BTN_SECONDARY} min-h-11 md:min-h-0`} onClick={onOpenGoals}>Open Goals</button> : null}
        </div>
      ) : null}
      {state.status === 'ready' && list.length ? (
        <div className="flex flex-col">
          {list.map((r) => <RequestRow key={r.uid} r={requestRow(r, now)} canManage={canManage} onApprove={(uid) => setSheet({ kind: 'approve', request: list.find((x) => x.uid === uid) })} onDecline={(uid) => setSheet({ kind: 'decline', request: list.find((x) => x.uid === uid) })} />)}
        </div>
      ) : null}
      {state.status === 'ready' && !canManage ? <p className={`m-0 mt-1 ${MUTED}`} data-testid="recruits-reader">ⓘ You can read these requests. A manager approves or declines them.</p> : null}
      {sheet?.kind === 'approve' && target ? <ApproveSheet request={target} models={models} onClose={() => setSheet(null)} onDone={(added) => { after(false); if (added) onAdded?.(); }} /> : null}
      {sheet?.kind === 'decline' && target ? <DeclineSheet request={target} row={requestRow(target, now)} onClose={() => setSheet(null)} onDone={(close) => after(close)} /> : null}
    </section>
  );
}
