import React, { useState } from 'react';
import { Sheet } from '../../../ui';
import { adminAiAgentsApi as api } from '../../../lib/api/adminAiAgents';
import { REASON_MAX, REASON_MIN, policyRefusal, refusalOf } from './refusals.js';
import { ceilingTeams, ceilingsChanged, ceilingsForm, ceilingsPayload, ceilingsView } from './teamCapacityModel.js';

/**
 * D7078 part 1 (#7078; D4137-p7, SA38 to SA41): HQ › AI agents › Operations › Policies,
 * the Team capacity card beside Caps. It reads the per-run ceiling (edited in Caps),
 * elastic runs per team and sub-agents per agent (the stored lane ceiling minus one),
 * says that sub-agents need the per-run ceiling, and lists D9454's `elastic_ceiling`:
 * the teams that ran at HQ's elastic ceiling in the last 30 UTC days. Edit opens the
 * ceilings panel (a side sheet; a bottom sheet on a phone): two fields, each with Stop
 * offering, and a required reason, saved by `PUT /api/admin/ai-agents/policy/capacity`
 * and audited. A refusal keeps the edits; `lanes_need_run_ceiling` links to Caps.
 *
 * Eadwyn's proposal on SA38 ("Raise elastic runs per team to [60]") is not built: no
 * route drafts a ceiling proposal. The teams it would cite are shown here as data.
 */
const BOX = 'space-y-3 rounded-xl border border-axal-hairline bg-white p-4 dark:border-gray-800 dark:bg-gray-900';
const MUTED = 'text-[12.5px] text-axal-muted dark:text-gray-400';
const EB = 'font-mono text-[11px] font-medium uppercase tracking-[.11em] text-axal-muted dark:text-gray-400';
const FIG = 'font-mono text-[22px] font-semibold leading-tight text-axal-ink dark:text-gray-100';
const FIELD = 'block w-[120px] rounded-lg border border-axal-hairline bg-white px-2.5 py-1.5 font-mono text-[13px] text-axal-ink min-h-11 disabled:bg-axal-ground disabled:text-axal-muted dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:disabled:bg-gray-800';
const PRIMARY = 'min-h-11 rounded-lg bg-axal-violet px-3 py-1.5 text-[12.5px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50';
const BTN = 'min-h-11 rounded-lg border border-axal-hairline px-3 py-1.5 text-[12.5px] font-semibold text-axal-ink disabled:cursor-not-allowed disabled:opacity-60 dark:border-gray-700 dark:text-gray-200';

function Ceiling({ label, value, note, off, readOnly, testId }) {
  return (
    <div className={`flex min-w-0 flex-col gap-1.5 rounded-[10px] border border-axal-hairline px-3.5 py-3 dark:border-gray-800 ${readOnly ? 'bg-axal-ground dark:bg-gray-950/40' : 'bg-white dark:bg-gray-900'}`} data-testid={testId}>
      <span className={EB}>{label}</span>
      {off ? <span className="inline-flex items-center gap-1.5 text-[15px] font-bold text-axal-muted dark:text-gray-400"><span aria-hidden="true" className="font-mono">⊘</span>{value}</span> : value}
      {note ? <span className="text-[12px] leading-[1.45] text-axal-muted dark:text-gray-400">{note}</span> : null}
    </div>
  );
}

function EditCeilings({ policy, onClose, onSaved }) {
  const [form, setForm] = useState(() => ceilingsForm(policy));
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const set = (patch) => { setForm((f) => ({ ...f, ...patch })); setError(null); };
  const save = async () => {
    const p = ceilingsPayload(form, reason, policy);
    if (!p.ok) { setError({ text: p.problem, field: p.field, code: p.code || null }); return; }
    setBusy(true); setError(null);
    try { await api.setCapacity(p.ceilings, p.reason); onSaved(); } catch (e) {
      const { code } = refusalOf(e);
      setError(code === 'lanes_need_run_ceiling' ? { text: 'Set the per-run ceiling first.', code } : { text: code ? policyRefusal(e) : 'The ceilings were not saved. Your edits are kept. Try again.', code });
    } finally { setBusy(false); }
  };
  const field = (k, label, hint, stop) => (
    <div className="flex flex-col gap-1.5">
      <label className="text-[13px] font-semibold text-axal-ink dark:text-gray-100" htmlFor={`ceil-${k}`}>{label} <span className="font-medium text-axal-muted dark:text-gray-400">· required</span></label>
      <div className="flex flex-wrap items-center gap-3">
        <input id={`ceil-${k}`} inputMode="numeric" className={`${FIELD} ${error?.field === k ? 'border-red-400 dark:border-red-700' : ''}`} value={form[stop] ? '' : form[k]} placeholder={form[stop] ? '—' : ''} disabled={form[stop]}
          onChange={(e) => set({ [k]: e.target.value })} data-testid={`ceil-${k}`} />
        <label className="flex min-h-11 items-center gap-2 text-[13px] text-axal-ink dark:text-gray-100">
          <input type="checkbox" checked={!!form[stop]} onChange={(e) => set({ [stop]: e.target.checked })} data-testid={`ceil-${k}-stop`} />Stop offering
        </label>
      </div>
      <span className={MUTED}>{hint}</span>
    </div>
  );
  return (
    <Sheet title="Edit ceilings" sub="Team capacity · applies to every team at its next start" width={480} phone="sheet" onClose={onClose} testId="ceil-sheet"
      footer={(
        <div className="flex justify-end gap-2">
          <button type="button" className={`${BTN} flex-1 md:flex-none`} onClick={onClose}>Cancel</button>
          <button type="button" className={`${PRIMARY} flex-1 md:flex-none`} disabled={busy || !ceilingsChanged(form, policy)} onClick={save} data-testid="ceil-save">{busy ? 'Saving…' : 'Save ceilings'}</button>
        </div>
      )}>
      <div className="flex flex-col gap-4 px-5 py-5">
        {field('elastic', 'Elastic runs per team', 'A whole number from 1 to 500. Teams already above it are held at it.', 'elasticStop')}
        {field('sub', 'Sub-agents per agent', 'A whole number from 0 to 49. Saved as lanes, counting the agent: 3 sub-agents is stored as 4.', 'subStop')}
        {error?.code === 'lanes_need_run_ceiling' ? (
          <div role="alert" className="flex flex-col gap-1.5 rounded-[10px] border border-red-200 bg-red-50 px-3 py-2.5 text-[13px] leading-[1.5] text-axal-destructive dark:border-red-800 dark:bg-red-900/20 dark:text-red-200" data-testid="ceil-need-run">
            <b>Set the per-run ceiling first.</b>
            <span className="text-axal-body dark:text-gray-300">Sub-agents share their agent’s monthly cap, and without a per-run ceiling one run’s cost has no bound.</span>
            <a href="#policy-caps" onClick={onClose} className="font-semibold text-axal-violet-deep underline dark:text-violet-300">Open Policies › Caps →</a>
          </div>
        ) : error ? <p role="alert" className="m-0 text-[12.5px] text-red-700 dark:text-red-300" data-testid="ceil-error">{error.text}</p> : null}
        <label className="flex flex-col gap-1.5 text-[13px] font-semibold text-axal-ink dark:text-gray-100">
          <span>Reason <span className="font-medium text-axal-muted dark:text-gray-400">· required</span></span>
          <textarea rows={3} maxLength={REASON_MAX} value={reason} onChange={(e) => { setReason(e.target.value); setError(null); }} data-testid="ceil-reason"
            className="block w-full rounded-lg border border-axal-hairline bg-white px-2.5 py-1.5 text-[13px] font-normal text-axal-ink dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100" />
          <span className={`${MUTED} font-normal`}>{REASON_MIN} to {REASON_MAX} characters. Logged in Audit with your name, the time, and before and after.</span>
        </label>
      </div>
    </Sheet>
  );
}

export default function TeamCapacity({ policy, elasticCeiling, reload }) {
  const [editing, setEditing] = useState(false);
  const [done, setDone] = useState('');
  const v = ceilingsView(policy);
  const teams = ceilingTeams(elasticCeiling);
  return (
    <section id="policy-team-capacity" className={BOX} aria-label="Team capacity" data-testid="policy-team-capacity">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h3 className="m-0 text-[13px] font-bold text-axal-ink dark:text-gray-100">Team capacity</h3>
          <p className={`m-0 ${MUTED}`}>The ceilings teams may reach. Every change takes a reason and is logged in Audit.</p>
        </div>
        <button type="button" className={`${PRIMARY} w-full sm:w-auto`} onClick={() => { setDone(''); setEditing(true); }} data-testid="policy-team-capacity-edit">Edit</button>
      </div>
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
        <Ceiling label="Per-run ceiling" readOnly testId="ceil-view-run"
          value={v.perRun == null ? <span className="text-[15px] italic text-axal-muted dark:text-gray-400">Not recorded</span> : <span className={FIG}>{v.perRunText}</span>}
          note={v.perRun == null ? <>Not set. <a href="#policy-caps" className="font-semibold text-axal-violet-deep underline dark:text-violet-300">Set it in Caps</a></> : <>The most one run may hold. Read here; edited in <a href="#policy-caps" className="font-semibold text-axal-violet-deep underline dark:text-violet-300">Caps</a>.</>} />
        <Ceiling label="Elastic runs per team" testId="ceil-view-elastic" off={v.elastic == null}
          value={v.elastic == null ? v.elasticText : <span className={FIG}>{v.elasticText}</span>} note={v.elasticNote} />
        <Ceiling label="Sub-agents per agent" testId="ceil-view-sub" off={v.subAgents == null || v.subAgents === 0}
          value={v.subAgents == null || v.subAgents === 0 ? v.subText : <span className="flex items-baseline gap-1.5"><span className="text-[13px] text-axal-muted dark:text-gray-400">up to</span><span className={FIG}>{v.subAgents}</span></span>} note={v.subNote} />
      </div>
      {v.nothingOffered ? <p className="m-0 rounded-[10px] border border-axal-hairline bg-axal-ground px-3 py-2 text-[12.5px] text-axal-body dark:border-gray-800 dark:bg-gray-950/40 dark:text-gray-300" data-testid="ceil-nothing">Nothing is offered. Teams keep a fixed number of agents at once, one task per agent.</p> : null}
      <p className={`m-0 rounded-[10px] border px-3 py-2 text-[12.5px] ${v.runWarning ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-100' : 'border-axal-hairline bg-axal-ground text-axal-body dark:border-gray-800 dark:bg-gray-950/40 dark:text-gray-300'}`} data-testid="ceil-run-note">
        {v.runWarning ? '⚠ ' : 'ⓘ '}Sub-agents cannot be offered until the per-run ceiling is recorded.
      </p>
      <div className="flex flex-col gap-1.5" data-testid="ceil-teams">
        <span className={EB}>Teams at the elastic ceiling · last {teams.days ?? 30} UTC days</span>
        {!teams.readable ? <p className={`m-0 ${MUTED}`} data-testid="ceil-teams-unreadable">Which teams reached the ceiling could not be read. That is not the same as none.</p>
          : !teams.rows.length ? <p className={`m-0 ${MUTED}`} data-testid="ceil-teams-none">No team ran at the ceiling.</p> : (
            <ul className="m-0 flex list-none flex-col p-0">
              {teams.rows.map((t) => <li key={t.key} className="flex flex-wrap justify-between gap-2 border-t border-axal-hairline py-1.5 text-[12.5px] dark:border-gray-800"><b className="text-axal-ink dark:text-gray-100">{t.name}</b><span className="font-mono text-axal-muted dark:text-gray-400">{t.line}</span></li>)}
            </ul>
          )}
      </div>
      {done ? <p role="status" className="m-0 text-[12.5px] text-emerald-700 dark:text-emerald-300" data-testid="ceil-done">{done}</p> : null}
      {editing ? <EditCeilings policy={policy} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); setDone('Saved. Teams reach the new ceilings at their next start.'); reload?.(); }} /> : null}
    </section>
  );
}
