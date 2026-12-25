/** D10626 part 3 (#10626, RMC-03, RMC-06, RMC-09): the comparison drawer over its estimate. The Worker says which peers are compared, and why each other one is not. */
import React, { useState } from 'react';
import { DataState } from '../../../ui/Honesty';
import { Sheet } from '../../../ui';
import { DT, MUTED, PRIMARY, SECONDARY } from './StudyParts.jsx';
import { FACTS, excludedBy, orderedPeers, peerDots, peerResult, readBetween, resultText } from './estimateModel.js';

const INK = 'text-axal-ink dark:text-gray-100';
const NOT = 'border border-l-4 border-axal-ink bg-white dark:border-gray-300 dark:bg-gray-900';
const LOOK = { compared: 'rounded-full border border-emerald-700 bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200', disputed: 'rounded-full border border-red-700 bg-red-50 text-red-800 dark:bg-red-950 dark:text-red-200', not_compared: `rounded-[4px] ${NOT} ${INK}` };
function PeerTag({ peer }) { const r = peerResult(peer); return <span className={`inline-flex items-center gap-1 px-2 py-px text-[11.5px] font-bold ${LOOK[r.key]}`}><span aria-hidden="true">{r.glyph}</span>{r.word}</span>; }
const Tile = ({ label, n, sub }) => <div className="rounded-lg border border-axal-hairline p-3 dark:border-gray-700"><dt className={DT}>{label}</dt><dd className={`m-0 font-mono text-[18px] font-bold ${INK}`}>{n}</dd><dd className={`m-0 ${MUTED}`}>{sub}</dd></div>;

const MARK = { compared: 'rounded-full bg-axal-violet dark:bg-violet-300', disputed: 'border border-red-700 bg-white text-red-700 dark:border-red-300 dark:bg-gray-900 dark:text-red-300', not_compared: 'rounded-full border border-dotted border-axal-ink bg-white dark:border-gray-300 dark:bg-gray-900' };
/** Three lanes told apart by shape as well as colour: a filled dot, a boxed "!", a dotted ring. */
function Dots({ b }) {
  const d = peerDots(b), lanes = [['compared', 'Compared', 'in the median'], ['disputed', 'Disputed', 'shown, not counted'], ['not_compared', 'Tracked, not compared', 'not in the median']];
  if (!d.rows.length) return <p className={`m-0 ${MUTED}`}>No peer has a figure to draw.</p>;
  return (
    <div role="img" aria-label={`${b.counts.compared} compared, ${b.counts.disputed} disputed and ${b.counts.excluded} not compared. Median ${resultText(b.median, b.unit)}. The table holds the same values.`} data-testid="peer-dots">
      <div aria-hidden="true" className="grid gap-3">{lanes.map(([k, label, sub]) => <div key={k} className="grid gap-1"><span className={`text-[12.5px] font-bold ${INK}`}>{label} · {sub}</span><div className="relative mx-2 h-5"><span className="absolute inset-x-0 top-1/2 border-t border-axal-hairline dark:border-gray-700" />
        {d.rows.filter((r) => r.result === k).map((r) => <span key={r.name} style={{ left: `${r.at * 100}%` }} className={`absolute top-1/2 flex h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 items-center justify-center text-[10px] font-extrabold ${MARK[k]}`}>{k === 'disputed' ? '!' : ''}</span>)}</div></div>)}
        <span className={`flex justify-between ${MUTED}`}><span>{resultText({ kind: 'value', value: String(d.min) }, b.unit)}</span><span>{resultText({ kind: 'value', value: String(d.max) }, b.unit)}</span></span></div>
    </div>
  );
}

const SHOWN = 10;
export default function EstimateDrawer({ read, phone = false, inputVersion = null, onClose, onExport }) {
  const [view, setView] = useState('Table');
  const [all, setAll] = useState(false);
  const b = read.value?.benchmark;
  const peers = b ? orderedPeers(b.peers) : [], shown = all ? peers : peers.slice(0, SHOWN);
  const excluded = b ? excludedBy(b) : [];
  return (
    <Sheet label="Peer comparison" eyebrow="Peer comparison" title={b ? `${b.metric} against comparable peers` : 'Peer comparison'} onClose={onClose} width={760} testId="estimate-drawer" footer={b ? (
      <div className="flex flex-wrap items-center justify-between gap-2"><span className={MUTED}>{readBetween(b)}{inputVersion ? ` Input version IV-${inputVersion}.` : ''}</span><span className="flex flex-wrap gap-2"><button type="button" className={SECONDARY} onClick={onClose}>Back to the estimate</button><button type="button" className={SECONDARY} onClick={onExport}>Export</button></span></div>) : null}>
      <div className="grid gap-4 px-5 py-4">
        {!b ? (read.error ? <DataState state={read.error.status === 404 ? 'refused' : 'unavailable'} what="This comparison" claim={read.error.message} onRetry={read.retry} announce="always" /> : <DataState state="loading" what="This comparison" />) : (<>
          <p className={`m-0 text-[13px] ${MUTED}`}>Compared on {FACTS.map(([k, l], i) => <React.Fragment key={k}>{i ? ' · ' : ''}{l.toLowerCase()} <b className={INK}>{b.terms[k]}</b></React.Fragment>)}</p>
          <dl className="m-0 grid grid-cols-2 gap-2 sm:grid-cols-4" data-testid="estimate-drawer-counts"><Tile label="Population" n={b.counts.tracked} sub="peers tracked" /><Tile label="Compared" n={b.counts.compared} sub="match on every fact" /><Tile label="Excluded" n={b.counts.excluded} sub="tracked, not compared" /><Tile label="Disputed" n={b.counts.disputed} sub="shown, not counted" /></dl>
          {excluded.length ? <p className={`m-0 flex flex-wrap items-center gap-1.5 ${MUTED}`}>Excluded by: {excluded.map((x) => <span key={x} className={`rounded-[4px] px-1.5 text-[11.5px] font-bold ${NOT} ${INK}`}>{x}</span>)}</p> : null}
          <section className="rounded-lg border border-axal-hairline p-3 dark:border-gray-700" data-testid="estimate-drawer-median"><span className={DT}>Median of the {b.counts.compared} compared peers</span><p className={`m-0 font-mono text-[18px] font-bold ${INK}`}>{resultText(b.median, b.unit)}</p><p className={`m-0 ${MUTED}`}>Computed from the compared peers only. No median is inferred from pooled or published group results.</p></section>
          <div className="flex flex-wrap items-center justify-between gap-2"><h3 className={`m-0 text-[14px] font-extrabold ${INK}`}>Peers</h3><span className="flex gap-1.5">{['Chart', 'Table'].map((v) => <button key={v} type="button" aria-pressed={view === v} className={view === v ? PRIMARY : SECONDARY} onClick={() => setView(v)}>{v}</button>)}</span></div>
          {view === 'Chart' ? <Dots b={b} /> : !peers.length ? <p className={`m-0 ${MUTED}`}>No peer is tracked in this comparison.</p> : phone ? (
            <ul className="m-0 grid list-none gap-2 p-0">{shown.map((p) => <li key={p.name} className="grid gap-1 rounded-lg border border-axal-hairline p-3 dark:border-gray-700" data-testid="estimate-peer"><span className="flex flex-wrap items-center justify-between gap-2"><b className={`text-[13px] ${INK}`}>{p.name}</b><span className={`font-mono text-[13px] ${INK}`}>{resultText({ kind: p.value == null ? 'not_recorded' : 'value', value: p.value }, b.unit)}</span></span><span><PeerTag peer={p} /></span>
              {p.differs.filter((d) => b.terms[d]).map((d) => <span key={d} className={MUTED}>{FACTS.find(([k]) => k === d)[1]} {p[d] ?? 'not recorded'}; this comparison uses {b.terms[d]}.</span>)}<span className={MUTED}>{p.source.label}, read {p.read_on}</span></li>)}</ul>
          ) : (
            <div className="overflow-x-auto"><table className="w-full border-collapse text-left text-[12.5px]"><caption className={`pb-2 text-left ${MUTED}`}>Compared peers first, then disputed, then tracked, not compared, each with the fact that differs.</caption>
              <thead><tr className="bg-axal-ground dark:bg-gray-800">{['Peer', 'Value', ...FACTS.map(([, l]) => l), 'Result'].map((x) => <th key={x} scope="col" className="px-2 py-1.5 font-bold text-axal-ink dark:text-gray-100">{x}</th>)}</tr></thead>
              <tbody>{shown.map((p) => <tr key={p.name} className={`border-b border-axal-hairline dark:border-gray-800 ${INK}`} data-testid="estimate-peer"><th scope="row" className="px-2 py-1.5">{p.name}<span className={`block text-[11px] font-normal ${MUTED}`}>{p.source.label}, read {p.read_on}</span></th><td className="px-2 py-1.5 font-mono">{resultText({ kind: p.value == null ? 'not_recorded' : 'value', value: p.value }, b.unit)}</td>
                {FACTS.map(([k]) => <td key={k} className={`px-2 py-1.5 ${p.differs.includes(k) ? 'font-extrabold' : ''}`}>{p.differs.includes(k) ? <><span aria-hidden="true">≠ </span><span className="sr-only">Differs: </span></> : null}{p[k] ?? 'Not recorded'}</td>)}<td className="px-2 py-1.5"><PeerTag peer={p} /></td></tr>)}</tbody></table></div>
          )}
          {view === 'Table' && peers.length > SHOWN && !all ? <p className={`m-0 flex items-center gap-2 ${MUTED}`}>Showing {SHOWN} of {peers.length}. <button type="button" className={SECONDARY} onClick={() => setAll(true)}>Show all {peers.length} peers</button></p> : null}
          <section className={`grid gap-1 rounded-lg p-3 text-[12.5px] ${NOT} ${INK}`}><b><span aria-hidden="true">⋯ </span>Tracked, not compared</b><span>A tracked peer stays on the list with its source and date, but is left out of the median because one of its facts does not match. Nothing is converted to make it fit. To compare it, record a figure on the same terms.</span></section>
        </>)}
      </div>
    </Sheet>
  );
}
