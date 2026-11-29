import React, { useEffect, useState } from 'react';
import { Lightbox, Pill, Sheet, Unrecorded } from '../../ui';
import { AgentIdentity, AgentPill } from './AgentMark.jsx';
import AgentCard, { RiskScale } from './AgentCard.jsx';
import AxalValuesBars from '../../components/profile/AxalValuesBars.jsx';
import { agentValueBars, fixedCaption } from './personaModel.js';
import * as agents from './agentsAdapter.js';
import AgentSkillsCard from './AgentSkillsCard.jsx';
// D1531 (#3742 E8, TM5m): its memory and scheduled duties.
import { AgentDuties, AgentMemory } from './AgentMemory.jsx';
// D9111 (#9111, SA17D): the agent's execution budget for its sponsor, read only (HQ sets the caps).
import { SponsorBudgetCard } from '../hq/aiAgents/BudgetParts.jsx';
import SponsorSheet from './SponsorSheet.jsx';
import { BTN_DANGER, BTN_PRIMARY, BTN_SECONDARY, FIELD, HonestBlock, MONO, MUTED } from './teamUi.jsx';
import { day } from '../account/companies/companiesModel.js';
import { agentName, agentSkillsScope, budgetLine, dayTime, eventWords, pauseWords } from './teamModel.js';
import { agentReadiness, lastAcceptedLine, whatItDoes } from './agentChoiceModel.js';

/**
 * D1497 (#3727, TM5a, TM5b) — an agent's profile, a Sheet at 640, from
 * `agentsAdapter.agent(uid)` (#3840's `GET /api/teams/agents/:uid`, wired).
 * Its events are drawn in words (`eventWords`), never as their kind codes.
 *
 * Name (first name and surname; it keeps the AI agent mark), the permission
 * matrix by module, this month's budget against its cap, its proposals by
 * outcome and its last 50 events. Pause, Remove and Edit cap each confirm
 * first and write through the adapter (`updateAgent`: `status`,
 * `monthly_cap_microusd`, `first_name`, `last_name`). A count the read did not
 * answer is "Not recorded"; a recorded 0 is 0.
 *
 * The visible title is the agent's name; its accessible name adds the role
 * (", CFO agent"). The name fields are read-only for anyone who cannot manage
 * the agent; for a manager they save through "Save name", never silently.
 *
 * D1612 (#3952, SK4): below the profile, its Skills and Values
 * (`AgentSkillsCard`, A2 #3956 through the adapter). #4363: its Skills link
 * opens the Skills tab of the scope the agent works in (`agentSkillsScope`).
 *
 * D4119 (#4119, AG5): the profile opens on the persona (D4117): its full
 * card with the status line, its Story and goal, and its Values, the same
 * block a person's Axal behavioral values use (`AxalValuesBars`), the top 3
 * highlighted and captioned "Fixed · part of who [Name] is", with the risk
 * scale. The persona is the agent's name, so the first-name and surname
 * fields are gone; no job title is drawn (the Worker sends none).
 *
 * D4387 (#4387): a manager's "Change sponsor" opens `SponsorSheet`, as TM9b's
 * "Choose a new sponsor" does (`editSponsor`), and TM9b's "Raise the cap"
 * opens Edit cap (`editCap`).
 *
 * D8769 (#8769, TMM02): the profile leads with the work. Its order is
 * whether it can run now (`agentReadiness`), "What {name} does" (its area of
 * work, model and where it works), its Skills (`AgentSkillsCard`, passed in
 * as `skills`), "Sponsor and cap", Permissions, Proposals and Activity; the
 * persona (D4119's card, Story and goal, Values with the risk scale) is kept
 * whole under "About {name}: story and values", one press away.
 *
 * D8769 part 3 (TMM07 B): the roster's menu opens the profile on its action:
 * `editPause` on the Pause or Resume confirm, `addSkills` on Add skills
 * (`AgentSkillsCard`'s `openAdd`, for a manager once its skills are read).
 *
 * D8769 part 4 (owner Q6 A): under Proposals, "Last accepted: a draft, 26 Nov" from the Worker's
 * `last_accepted`, its kind and day only (`lastAcceptedLine`).
 */

const PROPOSAL_KEYS = [['proposed', 'Proposed'], ['accepted', 'Accepted'], ['edited', 'Edited'], ['discarded', 'Discarded'], ['withdrawn', 'Withdrawn']];

export function Confirm({ title, body, button, danger, onCancel, onConfirm, refusal, testId }) {
  return (
    <Lightbox label={title} title={title} onClose={onCancel} width={480} testId={testId}
      footer={(
        <div className="flex justify-end gap-2">
          <button type="button" className={BTN_SECONDARY} onClick={onCancel}>Cancel</button>
          <button type="button" className={danger ? 'inline-flex h-10 items-center rounded-[9px] bg-axal-destructive px-4 text-[13.5px] font-semibold text-white hover:bg-red-800 dark:bg-red-600 dark:hover:bg-red-500' : BTN_PRIMARY} onClick={onConfirm} data-testid={testId ? `${testId}-yes` : undefined}>{button}</button>
        </div>
      )}>
      <p className="m-0 text-[13px] text-axal-ink dark:text-gray-100">{body}</p>
      {refusal ? <p role="alert" className="m-0 mt-2 text-[12.5px] text-axal-destructive dark:text-red-300">{refusal}</p> : null}
    </Lightbox>
  );
}

/** The profile body, from one `GET /api/teams/agents/:uid` answer. */
export function AgentProfile({ data, canManage, onAsk, legend = [], skills = null }) {
  const a = data.agent || {};
  const persona = a.persona || null;
  const outside = a.source === 'mcp_client';
  const used = data.month_spend?.available ? data.month_spend.value_microusd : null;
  const cap = a.monthly_cap_microusd ?? data.cap_microusd ?? null;
  const pct = used != null && cap ? Math.min(100, (used / cap) * 100) : null;
  const counts = data.proposals && typeof data.proposals === 'object' ? data.proposals : null;
  const resets = day(data.resets_at, { year: false });
  const name = agentName(a);
  const ready = agentReadiness(a);
  return (
    <div className="flex flex-col gap-5 px-5 py-5" data-testid="agent-profile">
      <section className="flex flex-col gap-1.5" data-testid="agent-readiness" data-state={ready.key}>
        <span className="flex flex-wrap items-center gap-1.5 text-[12.5px] text-axal-ink dark:text-gray-200" data-testid="agent-profile-status">
          {ready.key === 'paused' ? <span className="rounded-axal-pill bg-axal-amber px-2 py-0.5 text-[11px] font-semibold text-axal-amber-deep">Paused</span>
            : ready.key === 'active' ? <Pill tone="ok">Active</Pill>
              : <span className={`rounded-axal-pill px-2 py-0.5 text-[11px] font-semibold ${ready.tone === 'amber' ? 'bg-axal-amber text-axal-amber-deep' : 'border border-dotted border-gray-300 text-gray-600 dark:border-gray-600 dark:text-gray-400'}`}>{ready.pill}</span>}
          <span>{ready.line}</span>
        </span>
      </section>
      <section className="flex flex-col gap-1" data-testid="agent-does">
        <h3 className="m-0 text-[13px] font-bold text-axal-ink dark:text-gray-100">{`What ${name} does`}</h3>
        <p className="m-0 text-[13px] text-axal-ink dark:text-gray-200">{outside ? 'Connected app · runs on your own assistant' : <>Area of work · {whatItDoes(a)}</>}</p>
        {a.reads_line ? <p className={`m-0 ${MUTED}`}>{a.reads_line}</p> : null}
        {!outside ? <p className={`m-0 ${MUTED}`}>Platform model · {a.model_label || a.model_id || <Unrecorded />}</p> : null}
      </section>
      {skills || null}
      <section data-testid="agent-sponsor-cap">
        <h3 className="m-0 mb-1.5 text-[13px] font-bold text-axal-ink dark:text-gray-100">Sponsor and cap</h3>
        <p className="m-0 mb-1 text-[13px] text-axal-ink dark:text-gray-200">Sponsor: {a.sponsor?.name || <Unrecorded />}</p>
        {outside ? <p className={`m-0 ${MUTED}`}>Runs on your own assistant</p> : used == null ? <Unrecorded /> : (
          <>
            <p className="m-0 font-mono text-[13px] text-axal-ink dark:text-gray-100">{budgetLine(used, cap)}{cap == null ? <> · cap <Unrecorded /></> : null}</p>
            {pct != null ? (
              <div role="img" aria-label={budgetLine(used, cap, ' used')} className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-axal-ground dark:bg-gray-800">
                <div className="h-full bg-axal-violet" style={{ width: `${pct}%` }} />
              </div>
            ) : null}
          </>
        )}
        {!outside && resets ? <p className={`m-0 mt-1 ${MONO}`}>Resets {resets}</p> : null}
      </section>
      <section>
        <h3 className="m-0 mb-1.5 text-[13px] font-bold text-axal-ink dark:text-gray-100">Permissions</h3>
        <div role="table" aria-label="Permissions" className="rounded-axal-md border border-axal-hairline dark:border-gray-700">
          <div role="row" className="grid grid-cols-[minmax(0,1fr)_70px_110px_60px] gap-2 border-b border-axal-hairline px-3 py-2 dark:border-gray-800">
            {['Module', 'Read', 'Propose', 'Auto'].map((c) => <span key={c} role="columnheader" className="font-mono text-[11px] uppercase tracking-[.11em] text-axal-muted dark:text-gray-400">{c}</span>)}
          </div>
          {(data.matrix || []).map((m) => (
            <div key={m.module} role="row" className="grid grid-cols-[minmax(0,1fr)_70px_110px_60px] gap-2 border-b border-axal-hairline px-3 py-2 text-[13px] text-axal-ink last:border-b-0 dark:border-gray-800 dark:text-gray-200">
              <span role="cell">{m.label || m.module}</span>
              <span role="cell" aria-label={m.read ? 'Yes' : 'No'}>{m.read ? '✓' : '—'}</span>
              <span role="cell">{m.propose === 'proposals_only' ? 'Proposals only' : m.propose ? '✓' : '—'}</span>
              <span role="cell" aria-label="No">—</span>
            </div>
          ))}
        </div>
        <p className={`m-0 mt-1 ${MUTED}`}>Auto is off for every module in v1.</p>
      </section>
      <section>
        <h3 className="m-0 mb-1.5 text-[13px] font-bold text-axal-ink dark:text-gray-100">Proposals</h3>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          {PROPOSAL_KEYS.map(([k, label]) => (
            <div key={k} className="rounded-axal-md border border-axal-hairline px-3 py-2 dark:border-gray-700" data-testid={`agent-proposals-${k}`}>
              <span className={`block ${MUTED}`}>{label}</span>
              <b className="font-mono text-[17px] text-axal-ink dark:text-gray-100">{counts && Number.isFinite(Number(counts[k])) && counts[k] !== null ? Number(counts[k]) : <Unrecorded />}</b>
            </div>
          ))}
        </div>
        {(() => { const last = lastAcceptedLine(data.last_accepted); return <p className={`m-0 mt-1.5 ${MUTED}`} data-testid="agent-last-accepted" data-state={last.state}>{last.text}</p>; })()}
      </section>
      <section>
        <h3 className="m-0 mb-1.5 text-[13px] font-bold text-axal-ink dark:text-gray-100">Activity <span className={MONO}>· last 50</span></h3>
        {Array.isArray(data.events) && data.events.length ? (
          <ul className="m-0 flex list-none flex-col p-0">
            {data.events.map((e, i) => (
              <li key={`${e.at}-${i}`} className="flex justify-between gap-3 border-b border-axal-hairline py-1.5 text-[13px] text-axal-ink last:border-b-0 dark:border-gray-800 dark:text-gray-200">
                <span>{eventWords(e)}</span><span className={MONO}>{dayTime(e.at) || <Unrecorded />}</span>
              </li>
            ))}
          </ul>
        ) : <Unrecorded>Nothing recorded yet</Unrecorded>}
      </section>
      {persona ? (
        <details className="group rounded-axal-md border border-axal-hairline dark:border-gray-700" data-testid="agent-about">
          <summary className="flex min-h-[44px] cursor-pointer items-center gap-2 px-3 text-[13px] font-bold text-axal-ink dark:text-gray-100">{`About ${name}: story and values`}</summary>
          <div className="flex flex-col gap-5 border-t border-axal-hairline px-3 py-3 dark:border-gray-800">
            <AgentCard persona={persona} legend={legend} testId="agent-profile-card" />
            <section className="flex flex-col gap-1.5" data-testid="agent-story">
              <h4 className="m-0 text-[13px] font-bold text-axal-ink dark:text-gray-100">Story</h4>
              <p className="m-0 text-[13px] leading-[1.55] text-axal-ink dark:text-gray-200">{persona.story || <Unrecorded />}</p>
              <p className={`m-0 ${MUTED}`}>Goal · {persona.goal || <Unrecorded />}</p>
            </section>
            <section className="flex flex-col gap-2" data-testid="agent-values">
              <h4 className="m-0 text-[13px] font-bold text-axal-ink dark:text-gray-100">Values</h4>
              <AxalValuesBars testId="agent-value" highlight bars={agentValueBars(persona, legend)} caption={fixedCaption(persona.name)} />
              <div className="border-t border-axal-hairline pt-2 dark:border-gray-800"><RiskScale risk={persona.risk} /></div>
            </section>
          </div>
        </details>
      ) : outside ? <AgentIdentity name={name} role="Connected app" /> : <Unrecorded>Who this agent is was not recorded</Unrecorded>}
      {onAsk || null}
    </div>
  );
}

/** Edit cap: a new monthly cap above $0, through `updateAgent(uid, { monthly_cap_microusd })`. */
function CapEditor({ name, current, refusal, onCancel, onSave }) {
  const [value, setValue] = useState(current != null ? String(Number(current) / 1e6) : '');
  const ok = Number(value) > 0;
  return (
    <Lightbox label={`Edit the cap of ${name}`} title={`Edit the cap of ${name}`} onClose={onCancel} width={480} testId="agent-cap-editor"
      footer={(
        <div className="flex justify-end gap-2">
          <button type="button" className={BTN_SECONDARY} onClick={onCancel}>Cancel</button>
          <button type="button" className={BTN_PRIMARY} disabled={!ok} onClick={() => onSave(Math.round(Number(value) * 1e6))} data-testid="agent-cap-save">Save cap</button>
        </div>
      )}>
      <label className="flex flex-col gap-1">
        <span className="text-[13px] font-bold text-axal-ink dark:text-gray-100">Monthly cap</span>
        <input inputMode="decimal" className={`${FIELD} w-40`} value={value} onChange={(e) => setValue(e.target.value.replace(/[^0-9.]/g, ''))} placeholder="$" data-testid="agent-cap-input" />
        <span className={MUTED}>Must be more than $0. The agent pauses when it reaches the cap.</span>
      </label>
      {refusal ? <p role="alert" className="m-0 mt-2 text-[12.5px] text-axal-destructive dark:text-red-300">{refusal}</p> : null}
    </Lightbox>
  );
}

export default function AgentProfileSheet({ uid, scope = null, canManage, onAssign, editCap = false, editSponsor = false, editPause = false, addSkills = false, onClose, onChanged }) {
  const [block, setBlock] = useState(null);
  const [confirm, setConfirm] = useState(editCap ? 'cap' : editSponsor ? 'sponsor' : editPause ? 'pause' : null);
  const [refusal, setRefusal] = useState('');
  const [legend, setLegend] = useState([]);
  useEffect(() => { let alive = true; agents.agent(uid).then((b) => { if (alive) setBlock(b); }); return () => { alive = false; }; }, [uid]);
  // The six values' labels and meanings (D4117's legend), for the Values block.
  useEffect(() => { let alive = true; agents.personas().then((b) => { if (alive && b?.available) setLegend(b.value?.values || []); }); return () => { alive = false; }; }, []);
  const a = block?.available ? block.value.agent : null;
  const name = a ? agentName(a) : 'AI agent';
  const act = async (kind, patch) => {
    setRefusal('');
    const out = kind === 'remove' ? await agents.removeAgent(uid)
      : await agents.updateAgent(uid, patch || { status: a?.status === 'paused' ? 'active' : 'paused' });
    if (!out.available) { setRefusal(out.reason); return; }
    setConfirm(null); onChanged?.();
  };
  const manage = !!(a && (canManage || block?.value?.can_manage));
  const pause = a ? pauseWords(a) : null;
  // D8769: the accessible name adds what it does (", AI agent, Finance"), never the persona's motto.
  const does = a ? whatItDoes(a) : null;
  return (
    <>
      <Sheet width={640} onClose={onClose} testId="agent-profile-sheet"
        title={a ? <>{name}<span className="sr-only">{does ? `, AI agent, ${does}` : ', AI agent'}</span></> : 'AI agent'}
        sub={a ? a.source === 'mcp_client' ? <>AI agent · Connected app</> : <>AI agent · Platform model · {a.model_label || a.model_id || <Unrecorded />}</> : undefined}
        headerActions={a ? <span className="flex items-center gap-1.5"><AgentPill />{pause ? <span className="rounded-axal-pill bg-axal-amber px-2 py-0.5 text-[11px] font-semibold text-axal-amber-deep">Paused</span> : null}</span> : null}
        footer={manage ? (
          <div className="flex justify-end gap-2">
            {onAssign && <button type="button" className={BTN_PRIMARY} onClick={onAssign}>Assign a task</button>}
            <button type="button" className={BTN_SECONDARY} disabled={a.source === 'mcp_client' && a.paused_reason === 'awaiting_connection'} onClick={() => setConfirm('pause')} data-testid="agent-pause">{a.status === 'paused' ? 'Resume' : 'Pause'}</button>
            <button type="button" className={BTN_DANGER} onClick={() => setConfirm('remove')} data-testid="agent-remove">Remove</button>
            {a.source !== 'mcp_client' ? <>
              <button type="button" className={BTN_SECONDARY} onClick={() => setConfirm('sponsor')} data-testid="agent-change-sponsor">Change sponsor</button>
              <button type="button" className={BTN_PRIMARY} onClick={() => { setRefusal(''); setConfirm('cap'); }} data-testid="agent-edit-cap">Edit cap</button>
            </> : null}
          </div>
        ) : null}>
        {!block ? <p className={`m-0 px-5 py-5 ${MUTED}`}>Reading…</p>
          : !block.available ? <div className="px-5 py-5"><HonestBlock>{block.unreadable ? 'This agent could not be read.' : block.reason}{block.refused ? '' : ' That is not the same as having none.'}</HonestBlock></div>
            : (
              <>
                <AgentProfile data={block.value} canManage={manage} legend={legend}
                  skills={a.source !== 'mcp_client' ? <AgentSkillsCard agent={{ uid: a?.uid || uid, role_key: a?.role_key, scope: a?.scope || null }} canManage={manage} skillsScope={agentSkillsScope(scope, a)} openAdd={addSkills} /> : null} />
                {a.source !== 'mcp_client' ? <>
                <div className="flex flex-col gap-5 border-t border-axal-hairline px-5 py-5 dark:border-gray-800">
                  <AgentMemory uid={a?.uid || uid} canManage={manage} />
                  <AgentDuties uid={a?.uid || uid} />
                  <SponsorBudgetCard uid={a?.uid || uid} />
                </div></> : null}
              </>
            )}
      </Sheet>
      {confirm === 'pause' ? (
        <Confirm testId="agent-pause-confirm" title={a?.status === 'paused' ? `Resume ${name}?` : `Pause ${name}?`}
          body={a?.source === 'mcp_client'
            ? a.status === 'paused' ? 'It can use its permitted tools again. Proposals still wait for a person.' : 'It cannot use Axal VC tools until you resume it. Open proposals stay in Approvals.'
            : a?.status === 'paused' ? 'It can run again in its modules, up to its monthly cap.' : 'It stops running until you resume it. Open proposals stay in Approvals for people to decide.'}
          button={a?.status === 'paused' ? 'Resume' : 'Pause'} refusal={refusal} onCancel={() => setConfirm(null)} onConfirm={() => act('pause')} />
      ) : null}
      {confirm === 'cap' && a && manage && a.source !== 'mcp_client' ? (
        <CapEditor name={name} current={a.monthly_cap_microusd} refusal={refusal}
          onCancel={() => setConfirm(null)} onSave={(micro) => act('cap', { monthly_cap_microusd: micro })} />
      ) : null}
      {confirm === 'sponsor' && a && manage && a.source !== 'mcp_client' ? (
        <SponsorSheet uid={a.uid || uid} name={name} toolCount={Array.isArray(a.tools) ? a.tools.length : 0}
          onCancel={() => setConfirm(null)} onSaved={() => { setConfirm(null); onChanged?.(); }} />
      ) : null}
      {confirm === 'remove' ? (
        <Confirm testId="agent-remove-confirm" danger title={`Remove ${name}?`} body={a?.source === 'mcp_client' ? 'Its connected app is disconnected and its open proposals are withdrawn. Its history is kept.' : 'Its open proposals are withdrawn. Its history is kept.'}
          button="Remove" refusal={refusal} onCancel={() => setConfirm(null)} onConfirm={() => act('remove')} />
      ) : null}
    </>
  );
}
