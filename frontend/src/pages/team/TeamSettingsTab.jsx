import React from 'react';
import TeamAllowlists from './TeamAllowlists.jsx';
import { Unrecorded } from '../../ui';
import { AgentIdentity } from './AgentMark.jsx';
import { BTN_TEXT, HonestBlock, MUTED, TeamCard } from './teamUi.jsx';
import { WHO_PAYS, agentName, whoMayAddAgents, agentLine } from './teamModel.js';
// D1531 (#3742 E8, TM19a): the team's engine control.
import EngineControl from './EngineControl.jsx';

/**
 * D1497 (#3727, TM8a, TM9a5) — the Team's Settings tab.
 *
 * Wired now, because they are rules and not data: who pays (owner Q2 = B, answered) and who may add agents
 * (the owner's authority rule for the scope, with the full list of company
 * editors, which the canvas shortens). Per-agent caps and what each role reads
 * come from the agents read through `agentsAdapter`; `reads_line` is the Worker's
 * (#4733: the role's effective `works_in`), and "Not recorded" shows only when it is absent.
 * D4422 wires TM8a to the inherited model/tool lists through agentsAdapter.
 *
 * "Edit cap" opens the agent's profile with its cap editor open (#3840's
 * `PATCH /api/teams/agents/:uid`); "Open rule book" opens the Roles tab on
 * that agent's role (TM4b), not the agent.
 *
 * D7078 (#7078, TM22): the per-agent caps card grew into "What it can cost"
 * (`CapacityCost.jsx`, drawn by `EngineControl` under the engine card): cap,
 * spent this month, reserved by live runs and left. An editor opens an
 * agent's cap from its name there; the sponsor is on the agent's page.
 */
export default function TeamSettingsTab({ scope, agentsBlock, queueBlock, canManage, onEditCap, onOpenRulebook, onOpenApprovals, onAddAgent }) {
  const company = scope.company?.name;
  const list = agentsBlock?.available ? (agentsBlock.value?.agents || []) : null;
  return (
    <div className="flex flex-col gap-4" data-testid="team-settings">
      {/* D7078 (#7078, TM20 to TM22): the engine card with its live line, and what it can cost under it, from one engine read. */}
      <EngineControl scope={scope.kind === 'company' ? 'company' : 'project'} id={scope.kind === 'company' ? scope.company.uid : scope.project.id} canManage={canManage}
        teamName={scope.company?.name || scope.project?.name || 'this team'} agentsBlock={agentsBlock ?? null} queueBlock={queueBlock}
        onEditCap={onEditCap} onApprovals={onOpenApprovals} onAddAgent={onAddAgent} />
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <TeamCard title="Who pays" testId="team-settings-pays">
          <p className="m-0 text-[13px] text-axal-ink dark:text-gray-100">{WHO_PAYS}</p>
        </TeamCard>
        <TeamCard title="Who may add agents" testId="team-settings-who">
          <p className="m-0 text-[13px] text-axal-ink dark:text-gray-100" data-testid="team-settings-who-rule">{whoMayAddAgents(scope.kind, company, Boolean(scope.myAuthority))}</p>
          <p className={`m-0 mt-1 ${MUTED}`}>This follows each person’s role on the team. It is not set here.</p>
        </TeamCard>
      </div>
      <TeamAllowlists key={`${scope.kind}:${scope.kind === 'company' ? scope.company.uid : scope.project.id}`} scope={scope.kind === 'company' ? 'company' : 'project'} id={scope.kind === 'company' ? scope.company.uid : scope.project.id} />
      <TeamCard title="Data sharing per role" testId="team-settings-sharing">
        {list === null ? <HonestBlock>{agentsBlock?.reason || 'The agents could not be read.'} What each role reads arrives with them.</HonestBlock>
          : !list.length ? <p className={`m-0 ${MUTED}`}>No agent works here yet.</p> : (
            <ul className="m-0 flex list-none flex-col p-0">
              {list.map((a) => (
                <li key={a.uid} className="grid grid-cols-1 items-center gap-2 border-b border-axal-hairline py-2 last:border-b-0 md:grid-cols-[minmax(0,1.4fr)_minmax(0,2fr)_auto] dark:border-gray-800">
                  <AgentIdentity name={agentName(a)} role={agentLine(a)} size={24} />
                  <span className="text-[13px] text-axal-ink dark:text-gray-200">{a.reads_line || <Unrecorded />}</span>
                  {a.role_key ? <button type="button" className={BTN_TEXT} onClick={() => onOpenRulebook?.(a)} data-testid={`team-settings-rulebook-${a.uid}`}>Open rule book</button> : null}
                </li>
              ))}
            </ul>
          )}
      </TeamCard>
    </div>
  );
}
