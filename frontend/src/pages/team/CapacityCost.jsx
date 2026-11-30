import React from 'react';
import { AgentIdentity } from './AgentMark.jsx';
import { CouldNotRead } from './EngineParts.jsx';
import { BTN_SECONDARY, EYEBROW, MUTED } from './teamUi.jsx';
import { NOT_RECORDED, costRows, offeredOf, perRunFooter } from './capacityModel.js';

/**
 * D7078 part 1 (#7078, TM22, TM23E and TM28B): what the team's agents can cost, under the
 * engine card on Team › Settings, for readers and editors alike. One row per agent: its
 * monthly cap, spent this month (UTC), what its live runs reserve now (D9454's
 * `live.agents[].reserved_microusd`) and what is left. A spend or a reservation that
 * was not read is "Not recorded", never $0.00; an own-assistant agent is "Billed to its
 * own assistant". The footer names HQ's per-run ceiling only when a team can read it
 * (`capacity.offered.per_run_microusd`). On a phone each agent is a card.
 *
 * An editor opens an agent's cap from its name ("Edit cap", the agent's page).
 */
const COLS = 'md:grid-cols-[minmax(0,1.6fr)_130px_170px_170px_130px]';
const CELL = 'font-mono text-[13px] text-axal-ink dark:text-gray-100';

function Money({ v, tone }) {
  if (v === NOT_RECORDED) return <span className="text-[12.5px] italic text-axal-muted dark:text-gray-400">{NOT_RECORDED}</span>;
  return <span className={tone === 'amb' ? 'font-mono text-[13px] font-semibold text-amber-800 dark:text-amber-200' : CELL}>{v}</span>;
}

export default function CapacityCost({ agentsBlock, engine, engineStatus, canManage, onEditCap, onAddAgent }) {
  const loading = agentsBlock === null;
  const list = agentsBlock?.available ? (agentsBlock.value?.agents || []) : null;
  // The live block may be null (unreadable) or absent while the engine card itself is not ready: reservations then read Not recorded.
  const rows = list ? costRows(list, engine?.live ?? null) : [];
  const foot = engineStatus === 'ready' ? perRunFooter(offeredOf(engine)) : null;
  return (
    <section className="flex flex-col gap-3 rounded-axal-lg border border-axal-hairline bg-white p-4 md:p-[18px] dark:border-gray-700 dark:bg-gray-900" aria-label="What it can cost" data-testid="capacity-cost">
      <div className="flex flex-col gap-0.5">
        <h2 className="m-0 text-[15px] font-extrabold text-axal-ink dark:text-gray-100">What it can cost</h2>
        <p className={`m-0 ${MUTED}`}>Per agent, this UTC month. A cap is the most an agent may spend; its live runs hold money until they settle.</p>
      </div>
      {loading ? (
        <div className="flex flex-col gap-2" role="status" aria-label="Reading" data-testid="capacity-cost-loading">
          {[0, 1, 2].map((i) => <span key={i} aria-hidden="true" className="block h-9 animate-pulse rounded bg-axal-ground dark:bg-gray-800" />)}
          <span className={MUTED}>Reading…</span>
        </div>
      ) : list === null ? (
        <CouldNotRead text="The agents could not be read." second="The card above still works." testId="capacity-cost-unreadable" onRetry={null} />
      ) : !rows.length ? (
        <div className="flex flex-col items-start gap-2.5 py-4" data-testid="capacity-cost-empty">
          <b className="text-[14px] text-axal-ink dark:text-gray-100">No agents on this team yet.</b>
          <span className={MUTED}>Add an agent on People and agents; its cap and spend show here.</span>
          {canManage && onAddAgent ? <button type="button" className={`${BTN_SECONDARY} min-h-11 md:min-h-0`} onClick={onAddAgent}>+ Add an agent</button> : null}
        </div>
      ) : (
        <div role="table" aria-label="What it can cost" className="overflow-hidden rounded-[10px] md:border md:border-axal-hairline md:dark:border-gray-800">
          <div role="row" className={`hidden ${COLS} gap-3 bg-axal-ground px-3.5 py-2 md:grid dark:bg-gray-800`}>
            {['Agent', 'Monthly cap', 'Spent this month (UTC)', 'Reserved by live runs', 'Left this month'].map((t, j) => (
              <span key={t} role="columnheader" className={`${EYEBROW} ${j ? 'text-right' : ''}`}>{t}</span>
            ))}
          </div>
          {rows.map((r) => (
            <div key={r.uid} role="row" data-testid={`capacity-cost-row-${r.uid}`}
              className={`mb-2 grid grid-cols-[1fr_auto] gap-x-3 gap-y-1.5 rounded-[12px] border border-axal-hairline p-3.5 md:mb-0 ${COLS} md:items-center md:rounded-none md:border-0 md:border-t md:px-3.5 md:py-2.5 dark:border-gray-800`}>
              <span role="cell" className="col-span-2 flex min-w-0 flex-col gap-1 md:col-span-1">
                {r.own ? <AgentIdentity name={`${r.name}`} role="Its own assistant" size={26} /> : (
                  canManage && onEditCap
                    ? <button type="button" className="flex min-h-11 items-center text-left md:min-h-0" onClick={() => onEditCap({ uid: r.uid })} data-testid={`team-settings-edit-cap-${r.uid}`} aria-label={`${r.name}: edit cap`}><AgentIdentity name={r.name} size={26} /></button>
                    : <AgentIdentity name={r.name} size={26} />
                )}
                {r.note ? <span className={`text-[12px] ${r.atCap ? 'font-semibold text-amber-800 dark:text-amber-200' : 'text-axal-muted dark:text-gray-400'}`}>{r.atCap ? 'Paused · ' : ''}{r.note}</span> : null}
              </span>
              {r.own ? (
                <span role="cell" className="col-span-2 text-[12.5px] text-axal-muted md:col-span-4 md:text-right dark:text-gray-400" data-testid={`capacity-cost-own-${r.uid}`}>Billed to its own assistant</span>
              ) : (
                [['Monthly cap', r.cap], ['Spent this month (UTC)', r.spent], ['Reserved by live runs', r.reserved], ['Left this month', r.left]].map(([k, v], j) => (
                  <React.Fragment key={k}>
                    <span className="text-[12.5px] text-axal-muted md:hidden dark:text-gray-400" aria-hidden="true">{k}</span>
                    <span role="cell" className="text-right" data-testid={`capacity-cost-${['cap', 'spent', 'reserved', 'left'][j]}-${r.uid}`}><Money v={v} tone={j === 3 && r.leftNone ? 'amb' : null} /></span>
                  </React.Fragment>
                ))
              )}
            </div>
          ))}
        </div>
      )}
      {foot && rows.length ? <p className={`m-0 ${MUTED}`} data-testid="capacity-cost-footer">ⓘ {foot}</p> : null}
    </section>
  );
}
