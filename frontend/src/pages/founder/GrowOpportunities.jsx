/**
 * D10640 part 7 (#10640) — Grow › Customers › Pipeline: one row per customer opportunity with its next action and five
 * dated states (COR-01), as cards below 1024px (COR-09), and every state of the read (COR-19). A row opens its detail
 * (COR-02). Nothing here sends.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { growOpportunitiesApi } from '../../lib/api/growOpportunities.js';
import { DataState, StateChip } from '../../ui/Honesty.jsx';
import { usePhoneWidth } from '../../ui/phone/usePhoneWidth.js';
import GrowOpportunityDetail from './GrowOpportunityDetail.jsx';
import { CARD, MUTED, OpportunityCards, OpportunityTable, PLAIN, PRIMARY } from './GrowOpportunityParts.jsx';
import { AddOpportunitySheet, ImportOpportunitiesSheet } from './GrowOpportunitySheets.jsx';
import { importSentence, rowOf, totalsOf } from './growOpportunitiesModel.js';

function Totals({ items, total }) {
  return <>
    <dl className="m-0 grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="opportunity-totals">{totalsOf(items).map((t) => <div key={t.key} data-testid={`opportunity-total-${t.key}`} className={`${CARD} min-w-0 px-4 py-3`}>
      <dt className="text-[10px] font-extrabold uppercase tracking-[.06em] text-axal-muted dark:text-gray-400">{t.label}</dt>
      <dd className="m-0 mt-1">{t.value == null ? <StateChip kind="refused" label={t.note} /> : <><b className="block break-words text-[19px] tabular-nums text-axal-ink dark:text-gray-100">{t.value}</b><span className={`block ${MUTED}`}>{t.note}</span></>}</dd>
    </div>)}</dl>
    {items.length < total && <p className={`m-0 ${MUTED}`} data-testid="opportunity-totals-partial">These totals cover the {items.length} opportunities shown, of {total}.</p>}
  </>;
}

/** What an import did, kept until the next one: the sentence, then each row it left out. */
function ImportNotice({ result }) {
  return <div role="status" data-testid="opportunity-import-notice" className={result ? `${CARD} px-4 py-3 text-[12.5px] text-axal-ink dark:text-gray-100` : ''}>
    {result && <>
      <p className="m-0"><b>{result.file}</b> · {importSentence(result)}</p>
      {result.error && <p className="m-0 mt-1 text-red-800 dark:text-red-300">{result.error} You can import the same file again: rows already here are matched, not repeated.</p>}
      {result.skipped.length > 0 && <details className="mt-1"><summary className="min-h-[24px] cursor-pointer font-bold">Rows not imported</summary><ul className="m-0 mt-1 max-h-48 list-none overflow-y-auto p-0">{result.skipped.map((s) => <li key={s.line}>Line {s.line}: {s.reason}</li>)}</ul></details>}
    </>}
  </div>;
}

const clock = (at) => at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

export default function GrowOpportunities({ project }) {
  const pid = project.id;
  const [read, setRead] = useState({ pid: null, data: null, at: null, busy: true, error: null });
  const [sheet, setSheet] = useState(null);
  const [open, setOpen] = useState(null);
  const [imported, setImported] = useState(null);
  const phone = usePhoneWidth();
  const turn = useRef(0);

  /** `more` adds the next page. A read that fails keeps what this venture already showed, and an answer for another venture is dropped. */
  const load = useCallback(async (more = null) => {
    const mine = ++turn.current;
    setRead((r) => (r.pid === pid ? { ...r, busy: true } : { pid, data: null, at: null, busy: true, error: null }));
    try {
      const page = await growOpportunitiesApi.list(pid, more?.next_offset ?? 0);
      if (mine !== turn.current) return;
      const held = new Set((more?.items || []).map((o) => o.uid));
      const data = more ? { ...page, items: [...more.items, ...page.items.filter((o) => !held.has(o.uid))] } : page;
      setRead({ pid, data, at: new Date(), busy: false, error: null });
    } catch (e) {
      if (mine === turn.current) setRead((r) => ({ ...r, busy: false, error: { why: e?.status >= 400 && e.status < 500 ? e.message : null } }));
    }
  }, [pid]);
  useEffect(() => { setSheet(null); setOpen(null); setImported(null); load(); return () => { turn.current += 1; }; }, [load]);

  const data = read.pid === pid ? read.data : null;
  const items = data?.items || [];
  const rows = items.map(rowOf);
  return <section className="grid gap-3" aria-labelledby="grow-opportunities-title" data-testid="grow-opportunities">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0"><h2 id="grow-opportunities-title" className="m-0 text-[16px] font-extrabold text-axal-ink dark:text-gray-100">Opportunities{data ? ` · ${data.total}` : ''}</h2>
        <p className={`m-0 ${MUTED}`}>By next action date. A signed proposal never counts as collected or recurring.</p></div>
      {data?.can_write && <div className="flex flex-wrap gap-2 max-sm:w-full max-sm:[&>button]:flex-1">
        <button type="button" className={PLAIN} onClick={() => setSheet('import')} data-testid="opportunity-import">Import opportunities</button>
        <button type="button" className={PRIMARY} onClick={() => setSheet('add')} data-testid="opportunity-add">Add opportunity</button>
      </div>}
    </div>
    <ImportNotice result={imported} />
    {!data && read.error && <div className={`${CARD} p-4`} data-testid="opportunities-unavailable"><DataState size="block" state="unavailable" what="Opportunities" reason={read.error.why || undefined} claim="This does not mean there are none." onRetry={() => load()} /></div>}
    {!data && !read.error && <div className={`${CARD} p-4`} data-testid="opportunities-loading"><p className={`m-0 ${MUTED}`}>Loading opportunities</p><DataState size="block" state="loading" what="Opportunities" /></div>}
    {data && <>
      {read.error && <div role="alert" className={`${CARD} flex flex-wrap items-center gap-2 px-4 py-2 text-[12.5px] text-axal-ink dark:text-gray-100`} data-testid="opportunities-stale"><StateChip kind="stale" label={`Read at ${clock(read.at)}`} /><span>These could not be read again, so they may have changed since.</span><button type="button" className={PLAIN} onClick={() => load()}>Read again</button></div>}
      {data.total > 0 && <Totals items={items} total={data.total} />}
      <div className={`${CARD} overflow-hidden`} aria-busy={read.busy || undefined}>
        {data.total === 0 ? <div className="p-5" data-testid="opportunities-empty"><b className="text-[14px] text-axal-ink dark:text-gray-100">No opportunities yet</b><p className={`m-0 mt-1 ${MUTED}`}>{data.can_write ? 'Add one, or import a CSV file. An import merges rows that match an opportunity you already have, and sends no messages.' : 'Someone who can change this venture adds them.'}</p></div>
          : phone ? <OpportunityCards rows={rows} onOpen={setOpen} /> : <OpportunityTable rows={rows} onOpen={setOpen} of={project.name || 'this venture'} />}
      </div>
      {data.next_offset != null && <button type="button" className={`${PLAIN} justify-self-start`} disabled={read.busy} onClick={() => load(data)} data-testid="opportunities-more">Show more</button>}
    </>}
    {open && data && <GrowOpportunityDetail key={open} projectId={pid} uid={open} name={items.find((o) => o.uid === open)?.name} onClose={() => setOpen(null)} onChanged={() => load()} />}
    {sheet === 'add' && <AddOpportunitySheet members={data?.members || []} onClose={() => setSheet(null)} onAdd={async (body) => { await growOpportunitiesApi.add(pid, body); setSheet(null); load(); }} />}
    {sheet === 'import' && <ImportOpportunitiesSheet onClose={() => setSheet(null)} send={(chunk) => growOpportunitiesApi.importRows(pid, 'csv', chunk)} onDone={(result) => { setImported(result); setSheet(null); load(); }} />}
  </section>;
}
