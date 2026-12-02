import React, { useRef, useState } from 'react';
import { Lightbox } from '../../ui';
import { agentEngineApi } from '../../lib/api/agentEngine.js';
import { reportError } from '../../lib/log';
import { BTN_PRIMARY, BTN_SECONDARY, MUTED } from './teamUi.jsx';
import { CouldNotRead, Sentence, useEngineRead } from './EngineParts.jsx';
import CapacityCost from './CapacityCost.jsx';
import {
  ENGINE_TITLE, PAUSE_CONFIRM, PAUSE_TEAM, PAUSE_TEAM_HINT, TEAM_PAUSED,
  autonomyWord, engineBanner, refusalSentence, startLine,
} from './engineModel.js';
import {
  BACKLOG_DEFAULT, DAILY_DEFAULT, NOT_RECORDED, atMost, canUseDefault, useDefaultLabel, blockedReason, capacityBody, capacityForm, formChanged, inForceLine, limitsOf,
  liveCounts, offeredOf, pausedAgentLines, saveRefusal, stepped,
} from './capacityModel.js';

/**
 * D1531 (#3742 E8, TM19) and D7078 part 1 (#7078, TM20 to TM23): the engine's states.
 *
 *   EngineControl  TM20, Team › Settings: the live line (D9454's `live`: runs now and
 *                  why the next task is not starting; tasks ready; proposals awaiting),
 *                  pause this team's agents (a confirm first, saved at once), how many
 *                  work at once (Fixed 1 to 5, or Elastic up to the team's own limit,
 *                  never above HQ's), sub-agents per agent (lanes − 1), the review
 *                  backlog stop and the daily run limit, who starts a task ("Set by
 *                  Axal VC"), and "In force now" when admission applies less than was
 *                  saved. One Save sends every capacity change in one `PUT …/engine`;
 *                  a refusal keeps the edits. TM22's cost table (`CapacityCost`) sits
 *                  under it, from the same engine read. A reader sees the same card
 *                  with no controls.
 *   EngineBanner   TM19b: the kill switch, the engine pause or canary, and a
 *                  team pause, on Work and anywhere else that lacked it.
 *   StartTask      TM19f, the Work item sheet: the quote first ("Start ·
 *                  ~$0.04", "Holds up to $0.04 · you pay what it uses"), then
 *                  running, and every refusal as its own sentence.
 */
const CARD = 'flex flex-col gap-3 rounded-axal-lg border border-axal-hairline bg-white p-4 md:p-[18px] dark:border-gray-700 dark:bg-gray-900';
const ROW = 'flex flex-col gap-3 border-t border-axal-hairline py-3 md:flex-row md:items-start md:justify-between md:gap-5 dark:border-gray-800';
const LABEL = 'text-[13.5px] font-bold text-axal-ink dark:text-gray-100';
const STEP_BTN = 'grid h-11 w-11 place-items-center bg-axal-ground text-[16px] text-axal-ink disabled:cursor-not-allowed disabled:text-axal-faint md:h-9 md:w-9 dark:bg-gray-800 dark:text-gray-100 dark:disabled:text-gray-600';
const NUM = 'font-mono text-[13px] font-semibold text-axal-ink dark:text-gray-100';

const Skel = ({ w = '100%', h = 12 }) => <span aria-hidden="true" className="block animate-pulse rounded bg-axal-ground dark:bg-gray-800" style={{ width: w, height: h }} />;

function Header() {
  return (
    <div className="flex flex-col gap-0.5">
      <h2 className="m-0 text-[15px] font-extrabold text-axal-ink dark:text-gray-100">{ENGINE_TITLE}</h2>
      <p className={`m-0 ${MUTED}`}>How much work this team’s agents may do at once, and what it can cost. Agents propose; people decide.</p>
    </div>
  );
}

function Stepper({ value, shown, field, label, limits, disabled, onStep, wide = false, testId, inputRef }) {
  const { min, max } = limits;
  return (
    <span role="group" aria-label={label} className="inline-flex items-center overflow-hidden rounded-[9px] border border-gray-300 dark:border-gray-600" data-testid={testId ? `${testId}-stepper` : undefined}>
      <button type="button" ref={inputRef} className={STEP_BTN} aria-label={`Fewer · ${label}`} disabled={disabled || (value != null && value <= min)} onClick={() => onStep(field, -1)} data-testid={testId ? `${testId}-fewer` : undefined}>−</button>
      <span className={`${wide ? 'min-w-[64px]' : 'min-w-[48px]'} text-center ${NUM}`} aria-live="polite" data-testid={testId ? `${testId}-value` : undefined}>{shown ?? value}</span>
      <button type="button" className={STEP_BTN} aria-label={`More · ${label}`} disabled={disabled || (value != null && value >= max)} onClick={() => onStep(field, 1)} data-testid={testId ? `${testId}-more` : undefined}>+</button>
    </span>
  );
}

const NotOffered = ({ children = 'Not offered by the platform', testId }) => (
  <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-axal-muted dark:text-gray-400" data-testid={testId}><span aria-hidden="true" className="font-mono">⊘</span>{children}</span>
);
const DefaultChip = () => <span className="inline-flex min-h-5 items-center rounded-full border border-gray-300 px-2 text-[11.5px] text-axal-muted dark:border-gray-600 dark:text-gray-400">Platform default</span>;

/** TM21: the live line. Each count reads Not recorded on its own when its read failed; the rest still works. */
function LiveLine({ engine, tasksRead, queueBlock, canManage, onResume, onApprovals, onCapacity, onEditCap, agents }) {
  const c = liveCounts({ engine, tasks: tasksRead.data, queue: queueBlock });
  const why = engine?.live ? blockedReason(engine.live.next_blocked, engine) : null;
  const fig = (v, loading, testId) => (loading
    ? <span className="inline-block align-middle"><Skel w={22} h={12} /></span>
    : <b className={NUM} data-testid={testId}>{v ?? NOT_RECORDED}</b>);
  const act = !why?.action || (!canManage && why.action !== 'approvals') ? null
    : why.action === 'approvals' ? onApprovals : why.action === 'resume' ? onResume : onCapacity;
  const paused = pausedAgentLines(agents);
  return (
    <div aria-label="Live" className="flex flex-col gap-2 rounded-[10px] border border-axal-hairline bg-axal-ground/70 px-3.5 py-3 dark:border-gray-800 dark:bg-gray-950/40" data-testid="engine-live">
      <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-gray-700 dark:text-gray-300" data-testid="engine-live-line">
        <span aria-hidden="true" className={`block h-2 w-2 flex-none rounded-full ${why ? 'bg-amber-400' : 'bg-emerald-500'}`} />
        <span>{fig(c.runs, false, 'engine-live-runs')} working now</span>
        <span aria-hidden="true" className="text-axal-faint dark:text-gray-600">·</span>
        <span>{fig(c.ready, tasksRead.status === 'loading', 'engine-live-ready')} tasks ready</span>
        <span aria-hidden="true" className="text-axal-faint dark:text-gray-600">·</span>
        <span>{fig(c.proposed, queueBlock === null, 'engine-live-proposed')} proposals awaiting a decision</span>
      </p>
      {why ? (
        <div role="status" className="flex flex-wrap items-center gap-2.5 rounded-[10px] border border-amber-300 bg-amber-50 px-3 py-2.5 text-[13px] leading-[1.45] text-amber-900 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-100" data-testid="engine-live-blocked" data-code={why.code}>
          <span className="min-w-[200px] flex-1"><b>The next task is not starting.</b> {why.text}</span>
          {act ? <button type="button" className="min-h-11 text-[13px] font-bold underline md:min-h-0" onClick={act} data-testid="engine-live-action">{why.label} →</button> : null}
        </div>
      ) : null}
      {paused.map((p) => (
        <Sentence key={p.uid} tone="amb" testId={`engine-agent-paused-${p.reason}`}>
          {p.text}{p.action && canManage && onEditCap ? <> <button type="button" className="min-h-11 font-bold underline md:min-h-0" onClick={() => onEditCap({ uid: p.uid })} data-testid={`engine-raise-cap-${p.uid}`}>{p.action} →</button></> : null}
        </Sentence>
      ))}
    </div>
  );
}

export default function EngineControl({ scope, id, canManage = false, teamName = 'this team', agentsBlock, queueBlock, onEditCap, onApprovals, onAddAgent }) {
  const read = useEngineRead(() => agentEngineApi.engine(scope, id), [scope, id], 'agent-engine:engine');
  const tasksRead = useEngineRead(() => agentEngineApi.tasks(scope, id), [scope, id], 'agent-engine:engine-tasks');
  const [confirm, setConfirm] = useState(false);
  const [said, setSaid] = useState(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState(null);
  const capRef = useRef(null);
  const e = read.status === 'ready' ? read.data : null;
  const saved = e ? capacityForm(e) : null;
  // `form` is null until a field is edited, so a fresh read shows what is saved; edits outlive a refusal or a pause.
  const offered = offeredOf(e);
  const limits = limitsOf(offered);
  const f = form || saved;
  const dirty = !!(f && saved && formChanged(f, saved));

  const pause = async (paused) => {
    setBusy(true); setSaid(null);
    try { await agentEngineApi.setEngine(scope, id, { paused }); setConfirm(false); read.reload(); } catch (err) {
      setSaid(refusalSentence(err, 'The setting was not saved. Try again.')); reportError('agent-engine:set-engine', err);
    } finally { setBusy(false); }
  };
  const save = async () => {
    const b = capacityBody(f, saved, offered);
    if (!b.ok) { setSaid(b.text); return; }
    if (!Object.keys(b.body).length) return;
    setBusy(true); setSaid(null);
    try { await agentEngineApi.setEngine(scope, id, b.body); setForm(null); read.reload(); } catch (err) {
      setSaid(saveRefusal(err, offered)); reportError('agent-engine:set-capacity', err);
    } finally { setBusy(false); }
  };
  const set = (patch) => { setForm({ ...f, ...patch }); };
  const step = (field, delta) => set({ [field]: stepped(field, f[field], delta, offered) });
  const ro = !canManage;
  const banner = e ? engineBanner(e) : null;
  const inForce = e ? inForceLine(e) : null;
  const agents = agentsBlock?.available ? (agentsBlock.value?.agents || []) : [];

  return (
    <>
      {banner && banner.tone === 'kill' ? <Sentence tone="kill" testId="engine-halted">{banner.text}</Sentence> : null}
      {e?.scope_paused ? <Sentence tone="amb" testId="engine-team-paused">{TEAM_PAUSED}</Sentence> : null}
      <section className={CARD} aria-label={ENGINE_TITLE} data-testid="engine-control" data-state={read.status}>
        <Header />
        {read.status === 'loading' ? (
          <div className="flex flex-col gap-3" role="status" aria-label="Reading" data-testid="engine-loading">
            <Skel w="70%" h={14} /><Skel h={46} /><Skel h={46} /><Skel h={46} /><Skel w="60%" />
            <span className={MUTED}>Reading…</span>
          </div>
        ) : null}
        {read.status === 'off' ? (
          <div className="flex flex-col gap-2 py-1.5" data-testid="engine-off">
            <b className="text-[14px] text-axal-ink dark:text-gray-100">Agents are not switched on for this platform yet.</b>
            <span className={MUTED}>When Axal VC switches them on, this card shows how many work at once and what they can cost.</span>
          </div>
        ) : null}
        {read.status === 'refused' ? (
          <div className="flex flex-col gap-2 py-1.5" data-testid="engine-refused-read">
            <b className="text-[14px] text-axal-ink dark:text-gray-100">Only the team’s members can see how its agents work.</b>
            <span className={MUTED}>Ask a manager of {teamName} to add you.</span>
          </div>
        ) : null}
        {read.status === 'error' ? <CouldNotRead text="These settings could not be read." second="The rest of Settings still works." onRetry={read.reload} testId="engine-unreadable" /> : null}
        {e && f ? (
          <>
            <LiveLine engine={e} tasksRead={tasksRead} queueBlock={queueBlock} canManage={canManage} agents={agents}
              onResume={() => pause(false)} onApprovals={onApprovals} onEditCap={onEditCap} onCapacity={() => capRef.current?.focus?.()} />
            <div className="flex flex-col">
              <div className={`${ROW} border-t-0 pt-1`}>
                <span className="flex flex-col gap-0.5"><b className={LABEL}>{PAUSE_TEAM}</b><span className={MUTED}>{PAUSE_TEAM_HINT}</span></span>
                <button type="button" role="switch" aria-checked={!!e.scope_paused} aria-label={PAUSE_TEAM} disabled={ro || busy}
                  onClick={() => (e.scope_paused ? pause(false) : setConfirm(true))} data-testid="engine-pause"
                  className={`relative h-6 w-11 flex-none self-start rounded-full transition disabled:opacity-50 ${e.scope_paused ? 'bg-axal-violet dark:bg-violet-500' : 'bg-gray-300 dark:bg-gray-700'}`}>
                  <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition dark:bg-gray-100 ${e.scope_paused ? 'left-[22px]' : 'left-0.5'}`} />
                </button>
              </div>

              <div className={ROW} data-testid="engine-capacity">
                <span className="flex max-w-[640px] flex-col gap-0.5">
                  <b className={LABEL}>How many agents work at once</b>
                  <span className={MUTED}>{f.mode === 'fixed' ? 'Fixed: a number you choose, 1 to 5. Default 2.' : 'Elastic: up to this team’s own limit, never above the platform’s.'}</span>
                  {offered.elastic == null ? <span className="mt-1"><NotOffered testId="engine-elastic-off">Elastic: not offered by the platform</NotOffered></span> : null}
                </span>
                <div className="flex flex-col gap-2.5 md:items-end">
                  <div role="radiogroup" aria-label="Capacity" className="inline-flex gap-[3px] self-start rounded-[10px] border border-gray-300 bg-axal-ground p-[3px] md:self-end dark:border-gray-600 dark:bg-gray-800">
                    {[['fixed', 'Fixed'], ['elastic', 'Elastic']].map(([k, t]) => {
                      const sel = f.mode === k;
                      const off = k === 'elastic' && offered.elastic == null;
                      return (
                        <button key={k} type="button" role="radio" aria-checked={sel} disabled={ro || busy || off} onClick={() => set({ mode: k })} data-testid={`engine-mode-${k}`}
                          className={`inline-flex min-h-11 items-center gap-1.5 rounded-lg px-3.5 text-[13px] md:min-h-8 ${sel ? 'bg-white font-bold text-axal-ink shadow-sm dark:bg-gray-900 dark:text-gray-100' : off ? 'font-semibold text-axal-faint dark:text-gray-600' : 'font-semibold text-gray-700 dark:text-gray-300'} disabled:cursor-not-allowed`}>
                          {sel ? <span aria-hidden="true">✓</span> : null}{t}
                        </button>
                      );
                    })}
                  </div>
                  {f.mode === 'fixed' ? (
                    <span className="flex flex-wrap items-center gap-3">
                      <Stepper value={f.fixed} field="fixed" label="Agents at once" limits={limits.fixed} disabled={ro || busy} onStep={step} testId="engine" inputRef={capRef} />
                      <span className={MUTED}>agents at once · 1 to 5</span>
                    </span>
                  ) : (
                    <div className="flex flex-col gap-2" role="radiogroup" aria-label="Elastic limit">
                      <label className="flex min-h-11 items-center gap-2.5 text-[13px] text-axal-ink md:min-h-0 dark:text-gray-100">
                        <input type="radio" name={`elastic-${id}`} checked={f.elastic == null} disabled={ro || busy} onChange={() => set({ elastic: null })} data-testid="engine-elastic-most" />
                        The platform’s most ({offered.elastic ?? NOT_RECORDED})
                      </label>
                      <label className="flex min-h-11 flex-wrap items-center gap-2.5 text-[13px] text-axal-ink md:min-h-0 dark:text-gray-100">
                        <input type="radio" name={`elastic-${id}`} checked={f.elastic != null} disabled={ro || busy} onChange={() => set({ elastic: stepped('elastic', null, 0, offered) })} data-testid="engine-elastic-own" />
                        At most
                        {f.elastic != null ? <Stepper value={f.elastic} field="elastic" label="Agents at once" limits={limits.elastic} disabled={ro || busy} onStep={step} wide testId="engine-elastic" inputRef={capRef} /> : null}
                        {f.elastic != null ? <span className={MUTED}>agents at once</span> : null}
                      </label>
                      {atMost('elastic', f.elastic, offered) ? <span className={MUTED} data-testid="engine-elastic-ceiling">The platform’s most is {offered.elastic}.</span> : null}
                    </div>
                  )}
                </div>
              </div>

              <div className={ROW} data-testid="engine-subagents">
                <span className="flex max-w-[640px] flex-col gap-0.5">
                  <b className={LABEL}>Sub-agents per agent</b>
                  <span className={MUTED}>Extra hands an agent may start on parts of one task. 0 means each agent works alone.</span>
                  <span className="mt-0.5 text-[12.5px] leading-[1.45] text-gray-700 dark:text-gray-300">ⓘ Sub-agents share the agent’s monthly cap and sponsor.</span>
                </span>
                {offered.subAgents == null ? <NotOffered testId="engine-sub-off" /> : (
                  <span className="flex items-center gap-3">
                    <Stepper value={f.subAgents} field="subAgents" label="Sub-agents per agent" limits={limits.subAgents} disabled={ro || busy} onStep={step} testId="engine-sub" />
                    <span className={MUTED}>0 to {offered.subAgents}</span>
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 gap-3 border-t border-axal-hairline py-3 md:grid-cols-2 md:gap-4 dark:border-gray-800">
                {[
                  ['backlog', 'Review backlog stop', <>Agents stop starting work when <b className={NUM}>{f.backlog ?? BACKLOG_DEFAULT}</b> proposals wait for a decision.</>, '1 to 200'],
                  ['daily', 'Daily run limit', 'Runs per agent per UTC day. Default 20.', 'per agent per UTC day · 1 to 1,000'],
                ].map(([k, t, s, hint]) => (
                  <div key={k} className="flex flex-col gap-2 rounded-[10px] border border-axal-hairline bg-white px-3.5 py-3 dark:border-gray-800 dark:bg-gray-900" data-testid={`engine-${k}`}>
                    <span className="flex items-center gap-2"><b className={LABEL}>{t}</b>{f[k] == null ? <DefaultChip /> : null}</span>
                    <span className={MUTED}>{s}</span>
                    <span className="flex flex-wrap items-center gap-2.5">
                      <Stepper value={f[k]} shown={f[k] ?? (k === 'backlog' ? BACKLOG_DEFAULT : DAILY_DEFAULT)} field={k} label={t} limits={limits[k]} disabled={ro || busy} onStep={step} wide testId={`engine-${k}`} />
                      <span className="text-[12px] text-axal-muted dark:text-gray-400">{hint}</span>
                    </span>
                    {canUseDefault(k, f, ro) ? (
                      <button type="button" className="min-h-11 self-start rounded-md px-1 text-left text-[12.5px] font-semibold text-axal-violet underline-offset-2 hover:underline disabled:opacity-50 md:min-h-0 dark:text-violet-300"
                        disabled={busy} onClick={() => set({ [k]: null })} data-testid={`engine-${k}-default`}>{useDefaultLabel(k)}</button>
                    ) : null}
                  </div>
                ))}
              </div>

              <div className={ROW}>
                <span className="flex flex-col gap-0.5"><b className={LABEL}>Who starts a task</b><span className={MUTED}>{autonomyWord(e.autonomy)}</span></span>
                <span className="text-[12px] text-axal-muted dark:text-gray-400">Set by Axal VC</span>
              </div>
            </div>
            {e.halted ? <p className={`m-0 ${MUTED}`}>You can still change these settings; they apply when HQ resumes agents.</p> : null}
            {inForce ? <p className={`m-0 ${MUTED}`} data-testid="engine-in-force">In force now: <span className="font-mono">{inForce}</span></p> : null}
            {said ? <Sentence testId="engine-refused">{said}</Sentence> : null}
            {ro ? (
              <p className={`m-0 ${MUTED}`} data-testid="engine-reader">ⓘ Only the team’s editors can change this.</p>
            ) : (
              <div className="flex flex-wrap items-center gap-2.5 border-t border-axal-hairline pt-3 dark:border-gray-800">
                {dirty ? <span className="inline-flex min-h-[22px] items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-2.5 text-[12px] font-bold text-amber-900 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-100" data-testid="engine-unsaved"><span aria-hidden="true">●</span>Unsaved changes</span> : null}
                <span className="flex-1" />
                <button type="button" className={`${BTN_SECONDARY} min-h-11 flex-1 md:min-h-0 md:flex-none`} disabled={!dirty || busy} onClick={() => { setForm(null); setSaid(null); }} data-testid="engine-discard">Discard changes</button>
                <button type="button" className={`${BTN_PRIMARY} min-h-11 flex-1 md:min-h-0 md:flex-none`} disabled={!dirty || busy} onClick={save} data-testid="engine-save">{busy ? 'Saving…' : 'Save'}</button>
              </div>
            )}
          </>
        ) : null}
        {confirm ? (
          <Lightbox label={PAUSE_CONFIRM.title} title={PAUSE_CONFIRM.title} width={520} onClose={() => setConfirm(false)} testId="engine-pause-confirm"
            footer={(
              <div className="flex justify-end gap-2">
                <button type="button" className={BTN_SECONDARY} onClick={() => setConfirm(false)}>Cancel</button>
                <button type="button" className={BTN_PRIMARY} disabled={busy} onClick={() => pause(true)} data-testid="engine-pause-yes">Pause agents</button>
              </div>
            )}>
            <p className="m-0 text-[13px] text-axal-ink dark:text-gray-100">{PAUSE_CONFIRM.body}</p>
          </Lightbox>
        ) : null}
      </section>
      {agentsBlock !== undefined ? (
        <CapacityCost agentsBlock={agentsBlock} engine={e} engineStatus={read.status} canManage={canManage} onEditCap={onEditCap} onAddAgent={onAddAgent} />
      ) : null}
    </>
  );
}

/** TM19b: the engine's banner for a scope; nothing when nothing is paused or it cannot be read. */
export function EngineBanner({ scope, id }) {
  const read = useEngineRead(() => agentEngineApi.engine(scope, id), [scope, id], 'agent-engine:engine-banner');
  const b = read.status === 'ready' ? engineBanner(read.data) : null;
  if (!b) return null;
  return <Sentence tone="amb" testId={`engine-banner-${b.tone}`}>{b.text}</Sentence>;
}

/** TM19f: Start this task, the quote first. */
export function StartTask({ task, agentName = 'This agent', onStarted }) {
  const quote = useEngineRead(() => agentEngineApi.taskQuote(task.uid), [task.uid], 'agent-engine:task-quote');
  const [state, setState] = useState({ status: 'idle' });
  const line = startLine(quote.data?.quote);
  // A 4xx quote is a refusal with its own sentence; anything else leaves Start on with "Cost can’t be estimated right now".
  const qs = Number(quote.error?.status ?? quote.error?.response?.status ?? 0);
  const quoteRefused = (quote.status === 'error' || quote.status === 'refused') && qs >= 400 && qs < 500 ? refusalSentence(quote.error) : null;
  const start = async () => {
    setState({ status: 'running' });
    try {
      const r = await agentEngineApi.startTask(task.uid);
      setState({ status: 'started', run: r?.run || null });
      onStarted?.(r?.run || null);
    } catch (e) {
      const code = String(e?.data?.code || e?.code || '');
      setState({ status: 'refused', text: refusalSentence(e), tone: ['engine_paused', 'scope_paused', 'platform_paused', 'halted', 'gateway_limit'].includes(code) ? 'amb' : 'alert' });
      reportError('agent-engine:task-start', e);
    }
  };
  return (
    <div className="flex flex-col gap-2 rounded-axal-md border border-axal-hairline p-3 dark:border-gray-700" data-testid="start-task">
      <span className="text-[13px] font-bold text-axal-ink dark:text-gray-100">Start this task · {agentName}</span>
      <span className={MUTED} data-testid="start-hint">{quote.status === 'loading' ? 'Reading…' : quoteRefused || line.hint}</span>
      {state.status === 'running' ? <span role="status" className={MUTED}>Running…</span> : null}
      {state.status === 'started' ? <Sentence tone="ok" testId="start-started">Started. Its proposal waits in Approvals.</Sentence> : (
        <button type="button" className={`${BTN_PRIMARY} self-start`} onClick={start} disabled={state.status === 'running' || quote.status === 'loading' || !!quoteRefused}
          title={quoteRefused || undefined} data-testid="start-button">{line.button}</button>
      )}
      {state.status === 'refused' ? <Sentence tone={state.tone} testId="start-refused">{state.text}</Sentence> : null}
    </div>
  );
}
