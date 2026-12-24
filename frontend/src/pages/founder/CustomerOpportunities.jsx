import { useCallback, useEffect, useRef, useState } from 'react';
import { growOpportunitiesApi as oppApi } from '../../lib/api/growOpportunities.js';
import { DataState } from '../../ui/Honesty.jsx';
import { usePhoneWidth } from '../../ui/phone/usePhoneWidth.js';
import CustomerOpportunityDetail, { State, STATES } from './CustomerOpportunityDetail.jsx';
import CustomerOpportunityForm, { BTN, PRIMARY } from './CustomerOpportunityForm.jsx';
import { STAGES, importLine, importRows, time, totalLine } from './customerOpportunityModel.js';

/**
 * D10640 part 2 (#10640, boards COR-01, COR-09, COR-10 and COR-19): the opportunities at the top of Grow › Customers.
 * One row each with five separately dated states, four totals that say what they count, and an import that shows what
 * it will read before it writes. Nothing on it sends a message.
 */
const MUTED = 'text-axal-muted dark:text-gray-400';
const CARD = 'rounded-xl border border-axal-hairline bg-white dark:border-gray-800 dark:bg-gray-900';
const TOTALS = [['signed_scope', 'Signed scope'], ['collected', 'Collected, net of refunds'], ['late', 'Late'], ['recurring', 'Recurring'], ['renewals_due', 'Renewal decisions due']];

export default function CustomerOpportunities({ project, canWrite = true, onOpenChange = null }) {
  const phone = usePhoneWidth();
  const [read, setRead] = useState({ loading: true, data: null, error: null });
  const [open, setOpen] = useState(null);
  const [adding, setAdding] = useState(false);
  const [pick, setPick] = useState(null);
  const [said, setSaid] = useState(null);
  const live = useRef(0); const file = useRef(null); const back = useRef(null); const busy = useRef(false);
  const load = useCallback(async () => {
    const turn = ++live.current;
    setRead((r) => ({ ...r, loading: true }));
    try { const data = await oppApi.list(project); if (turn === live.current) setRead({ loading: false, data, error: null }); } catch (error) {
      if (turn === live.current) setRead((r) => ({ loading: false, data: error?.status === 404 || error?.status === 403 ? null : r.data, error }));
    }
  }, [project]);
  // Another venture's rows never stay on the screen while this one's are read.
  useEffect(() => { setRead({ loading: true, data: null, error: null }); setOpen(null); setPick(null); setSaid(null); load(); return () => { live.current += 1; }; }, [load]);
  // Closing the detail puts the focus back on the row it was opened from.
  useEffect(() => { if (!open && back.current) { document.getElementById(`opp-open-${back.current}`)?.focus?.(); back.current = null; } }, [open]);

  useEffect(() => { onOpenChange?.(!!open); return () => onOpenChange?.(false); }, [open, onOpenChange]);

  const choose = async (e) => {
    const chosen = e.target.files?.[0]; e.target.value = '';
    if (!chosen) return;
    setSaid(null);
    try { setPick({ name: chosen.name, ...importRows(await chosen.text()) }); } catch { setPick({ name: chosen.name, problem: 'This file could not be read.' }); }
  };
  const send = async () => {
    if (busy.current) return; busy.current = true; setPick((p) => ({ ...p, sending: true }));
    try {
      const r = await oppApi.importRows(project, pick.name, pick.rows);
      setPick(null); setSaid({ line: importLine({ ...r, rows_refused: r.refused.length }), refused: r.refused }); load();
    } catch (cause) { setPick((p) => ({ ...p, sending: false, failed: cause?.status && cause.status < 500 ? cause.message : 'The import did not finish. Import the file again: a row already added is matched, not added twice.' })); } finally { busy.current = false; }
  };
  const { data, error } = read;
  if (open) return <CustomerOpportunityDetail project={project} uid={open} team={data?.team} onChanged={load} onClose={() => { back.current = open; setOpen(null); }} />;
  const opener = (o) => <button type="button" id={`opp-open-${o.uid}`} className="min-h-11 text-left text-[13.5px] font-bold text-axal-violet-deep underline-offset-2 [overflow-wrap:anywhere] hover:underline sm:min-h-0 dark:text-violet-300" onClick={() => setOpen(o.uid)} data-testid="opp-open">{o.account}</button>;
  const under = (o) => <span className={`block text-[12px] ${MUTED}`}>{o.title} · {STAGES[o.stage]} · {o.owner?.name || 'No owner'}</span>;
  return (
    <section className="flex flex-col gap-3" aria-labelledby="opp-heading" data-testid="opportunities">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0"><h2 id="opp-heading" className="m-0 text-[16px] font-bold text-axal-ink dark:text-gray-100">Opportunities{data ? ` · ${data.total}` : ''}</h2>
          <p className={`m-0 text-[12.5px] ${MUTED}`}>Scope, delivery, collection and renewal are dated separately. A signed proposal is never counted as collected.</p></div>
        {canWrite && data?.can_add ? <div className="flex flex-wrap gap-2"><input ref={file} type="file" accept=".csv,text/csv" className="sr-only" tabIndex={-1} aria-label="Opportunities file" onChange={choose} data-testid="opp-file" />
          <button type="button" className={BTN} onClick={() => file.current?.click()}>Import opportunities</button><button type="button" className={PRIMARY} onClick={() => setAdding(true)} data-testid="opp-add">Add opportunity</button></div> : null}
      </div>
      {pick ? <div className={`${CARD} flex flex-col gap-2 p-3 text-[13px] text-axal-ink dark:text-gray-100`} data-testid="opp-import">
        <b className="[overflow-wrap:anywhere]">{pick.name}</b>
        {pick.problem ? <span role="alert">{pick.problem} Nothing was imported.</span> : <span>{pick.rows.length} row{pick.rows.length === 1 ? '' : 's'} to read. A row that matches an opportunity fills only what is empty there. No message is sent.</span>}
        {pick.failed ? <span role="alert" className="text-red-800 dark:text-red-300">{pick.failed}</span> : null}
        <div className="flex flex-wrap gap-2">{pick.rows ? <button type="button" className={PRIMARY} onClick={send} disabled={pick.sending} data-testid="opp-import-go">{pick.sending ? 'Importing…' : 'Import'}</button> : null}<button type="button" className={BTN} onClick={() => setPick(null)}>Cancel</button></div>
      </div> : null}
      <div role="status" aria-live="polite">{said ? <div className={`${CARD} p-3 text-[12.5px] text-axal-ink dark:text-gray-100`} data-testid="opp-import-said">{said.line}{said.refused?.length ? <ul className="m-0 mt-1 list-none p-0">{said.refused.map((r) => <li key={r.row}>Row {r.row}: {r.message}</li>)}</ul> : null}</div>
        : data?.last_import ? <p className={`m-0 text-[12.5px] ${MUTED}`} data-testid="opp-last-import">Last import {time(data.last_import.imported_at)}: {importLine(data.last_import)}</p> : null}</div>
      {error && data ? <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-amber-400 p-3 text-[12.5px] text-axal-ink dark:text-gray-100" data-testid="opp-stale">This could not be refreshed. What is below was read {time(data.read_at)} and may be out of date. <button type="button" className={BTN} onClick={load}>Try again</button></div> : null}
      {!data ? (read.loading ? <DataState state="loading" size="block" /> : error?.status === 404 || error?.status === 403 ? <DataState state="refused" size="block" what="Opportunities" reason="Customer opportunities are read by this venture’s own team." claim="" /> : <DataState state="unavailable" size="block" what="Opportunities" onRetry={load} />) : <>
        {data.total ? <dl className="m-0 grid grid-cols-2 gap-2 lg:grid-cols-5" data-testid="opp-totals">{TOTALS.map(([k, label]) => { const t = totalLine(data.totals[k], k); return <div key={k} className={`${CARD} min-w-0 p-3`}><dt className={`text-[11.5px] font-semibold ${MUTED}`}>{label}</dt><dd className="m-0 text-[18px] font-bold text-axal-ink [overflow-wrap:anywhere] dark:text-gray-100">{t.value ?? '–'}<span className={`block text-[11.5px] font-normal ${MUTED}`}>{t.note}</span></dd></div>; })}</dl> : null}
        {data.not_shared ? <p className={`m-0 text-[12.5px] ${MUTED}`} data-testid="opp-not-shared">{data.not_shared} more {data.not_shared === 1 ? 'is' : 'are'} not shared with you. Their owners can grant you a function.</p> : null}
        {!data.items.length ? <p className={`${CARD} m-0 p-4 text-[13px] text-axal-ink dark:text-gray-100`} data-testid="opp-empty">{data.not_shared ? 'None is shared with you.' : 'No opportunity is recorded yet.'}{canWrite && data.can_add ? ' Add one, or import a file with an Account and an Opportunity column.' : ''}</p>
          : phone ? <ul className="m-0 flex list-none flex-col gap-2 p-0">{data.items.map((o) => <li key={o.uid} className={`${CARD} p-3`}>{opener(o)}{under(o)}<dl className="m-0 mt-2 grid grid-cols-2 gap-x-3 gap-y-2">{STATES.map(([part, label]) => <div key={part} className="min-w-0 [overflow-wrap:anywhere]"><dt className={`text-[11.5px] ${MUTED}`}>{label}</dt><dd className="m-0"><State part={part} state={o.states[part]} /></dd></div>)}</dl></li>)}</ul>
            : <div className={`${CARD} overflow-x-auto`} role="region" aria-label="Opportunities table" tabIndex={0}><table className="w-full min-w-[720px] border-collapse text-left text-[13px]"><caption className="sr-only">One row for each opportunity, with five dated states</caption>
              <thead><tr className={`text-[11.5px] ${MUTED}`}><th scope="col" className="p-2.5">Opportunity · owner</th>{STATES.map(([part, label]) => <th key={part} scope="col" className="p-2.5">{label}</th>)}</tr></thead>
              <tbody>{data.items.map((o) => <tr key={o.uid} className="border-t border-axal-hairline align-top dark:border-gray-800"><th scope="row" className="max-w-[200px] p-2.5 font-normal">{opener(o)}{under(o)}</th>{STATES.map(([part]) => <td key={part} className="max-w-[170px] p-2.5 [overflow-wrap:anywhere]"><State part={part} state={o.states[part]} />{part === 'next_action' && o.states.next_action.buyer_criterion ? <span className={`block text-[12px] ${MUTED}`}>Criterion: {o.states.next_action.buyer_criterion}</span> : null}</td>)}</tr>)}</tbody></table></div>}
        {data.items.length < data.total ? <p className={`m-0 text-[12.5px] ${MUTED}`}>The first {data.items.length} of {data.total} by next action date. The totals cover all of them.</p> : null}
      </>}
      {adding ? <CustomerOpportunityForm form="add" onClose={() => setAdding(false)} onSave={async (body) => { const { uid } = await oppApi.add(project, body); setSaid(null); load(); setOpen(uid); }} /> : null}
    </section>
  );
}
