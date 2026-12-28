/**
 * D10626 part 3 (#10626, boards RMC-01, RMC-02, RMC-04 to RMC-07 and RMC-09): a study's market estimates, inside Size and
 * scenarios. `?estimate=` opens one sheet, `&scenario=` one of its scenarios and `&peers=` a comparison over it. Every figure
 * is calculated by the Worker each time it is read; nothing here adds, rounds or fills in. An archived project is read-only.
 */
import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { DataState } from '../../../ui/Honesty';
import { usePhoneWidth } from '../../../ui/phone/usePhoneWidth.js';
import { marketEstimatesApi } from '../../../lib/api/marketEstimates.js';
import { CARD, DT, H2, MUTED, PRIMARY, SECONDARY, TEXT_BTN } from './StudyParts.jsx';
import { studyHref } from './studyModel.js';
import { ChangeSheet, NewComparisonSheet, NewEstimateSheet } from './EstimateForms.jsx';
import EstimateDrawer from './EstimateDrawer.jsx';
import { RESULTS, crossSummary, estimateHref, gapWords, newerEdition, periodResult, reportHold, resultText, scenarioName, sourceNotices, termState, termValue } from './estimateModel.js';

const INK = 'text-axal-ink dark:text-gray-100';
const PILL = 'inline-flex w-fit items-center gap-1 rounded-full border px-2 py-px text-[11.5px] font-bold';
const TONE = { ok: 'border-emerald-700 bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200', change: 'border-amber-700 bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-200', none: `border-dotted border-gray-500 italic ${MUTED}`, current: 'border-axal-hairline text-axal-ink dark:border-gray-600 dark:text-gray-100', disputed: 'border-red-700 bg-red-50 text-red-800 dark:bg-red-950 dark:text-red-200', withdrawn: 'border-double border-[3px] border-gray-600 text-axal-ink dark:text-gray-100' };
const Pill = ({ tone, glyph, word }) => <span className={`${PILL} ${TONE[tone] ?? TONE.none}`}><span aria-hidden="true" className="not-italic">{glyph}</span>{word}</span>;

/** A result's figure, or its own word, glyph and border: the four never look alike (RMC-04). */
export function Figure({ result, unit = '', big = false }) {
  const r = RESULTS[result?.kind];
  if (result?.value != null) return <span className={`font-mono ${big ? 'text-[17px] font-bold' : ''}`}>{resultText(result, unit)}{result.kind === 'zero' ? <span className={`ml-1.5 ${PILL} ${RESULTS.zero.look}`}>Zero</span> : null}</span>;
  const x = r ?? RESULTS.not_recorded;
  return <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-px text-[11.5px] font-bold ${INK} ${x.look}`}><span aria-hidden="true" className="not-italic">{x.glyph}</span>{x.word}</span>;
}

function useRead(load, key) {
  const [n, setN] = useState(0);
  const [state, setState] = useState({});
  useEffect(() => {
    let live = true;
    setState({});
    if (key == null) return undefined;
    Promise.resolve().then(load).then((value) => { if (live) setState({ value }); }, (error) => { if (live) setState({ error }); });
    return () => { live = false; };
  }, [key, n]); // eslint-disable-line react-hooks/exhaustive-deps
  return { ...state, retry: () => setN((x) => x + 1) };
}
const Problem = ({ read, what }) => <DataState state={read.error.status >= 400 && read.error.status < 500 ? 'refused' : 'unavailable'} what={what} claim={read.error.message} onRetry={read.retry} announce="always" />;

function Equation({ s }) {
  const last = s.inputs.periods.length - 1;
  return (
    <section className={`${CARD} lg:col-span-2`} data-testid="estimate-equation">
      <div className="flex flex-wrap items-center justify-between gap-2"><h4 className={H2}>Bottom-up equation</h4><Pill tone="ok" glyph="✓" word={s.parent ? `Follows from S-${s.parent.number}` : `Reproduces IV-${s.input.version}`} /></div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-axal-hairline bg-axal-ground p-3 dark:border-gray-700 dark:bg-gray-950">
        {s.inputs.terms.map((t, i) => <React.Fragment key={t.key}>{i ? <span aria-hidden="true" className={INK}>×</span> : null}<span className={`grid gap-0.5 ${INK}`}><span className="text-[12px]">{t.label}</span><Figure result={termValue(t, last)} unit={t.percent ? '%' : ''} big /><span className={`text-[11.5px] ${MUTED}`}>{t.unit}</span></span></React.Fragment>)}
        <span aria-hidden="true" className={INK}>=</span><span className={`grid gap-0.5 border-l border-axal-hairline pl-3 dark:border-gray-700 ${INK}`} data-testid="estimate-base"><span className="text-[12px]">Market size</span><Figure result={s.calculation.base} big /><span className={`text-[11.5px] ${MUTED}`}>{s.estimate.unit}</span></span>
      </div>
      <p className={`m-0 ${MUTED}`}>For {s.calculation.period}. Each term below carries its source and the date it was read.</p>
    </section>
  );
}
function Sensitivity({ s }) {
  const x = s.calculation.sensitivity, term = x && s.inputs.terms.find((t) => t.key === x.driven_by);
  return (
    <section className={CARD} data-testid="estimate-sensitivity"><h4 className={H2}>Sensitivity range</h4>
      {!x ? <p className={`m-0 ${MUTED}`}>{s.calculation.base.value == null ? 'No range: the market size itself has no figure.' : 'No range: no source states a low and a high.'}</p> : (<>
        <dl className="m-0 grid gap-2">{[['Low', x.low], ['Base', s.calculation.base.value], ['High', x.high]].map(([k, v]) => <div key={k} className={`flex flex-wrap items-baseline justify-between gap-2 rounded-lg border px-3 py-2 ${k === 'Base' ? 'border-axal-violet dark:border-violet-400' : 'border-axal-hairline dark:border-gray-700'}`}><dt className={DT}>{k}</dt><dd className={`m-0 font-mono text-[14px] font-bold ${INK}`}>{resultText({ kind: 'value', value: v })}</dd></div>)}</dl>
        <p className={`m-0 ${MUTED}`}>{s.estimate.unit}. Driven most by <b className={INK}>{term?.label}</b> ({resultText({ kind: 'value', value: term?.low })} to {resultText({ kind: 'value', value: term?.high })}{term?.percent ? ' %' : ''}, the source’s stated range). Other terms held at base.</p></>)}
    </section>
  );
}
/** RMC-04 and RMC-05: what happened to a linked source since. The scenario keeps its edition; only a new one can use another. */
function SourceNotices({ s, canEdit, onNew }) {
  const list = sourceNotices(s);
  if (!list.length) return null;
  return (
    <div role="status" data-testid="estimate-source-notices"><ul className="m-0 grid list-none gap-2 p-0">{list.map((n) => (
      <li key={n.key} className={`flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border px-3 py-2 text-[13px] ${n.kind === 'stale' ? TONE.change : `${TONE.withdrawn} bg-white dark:bg-gray-900`}`}>
        <span aria-hidden="true">{n.kind === 'stale' ? '◷' : '⊖'}</span><span className="min-w-0 flex-1 basis-60"><b>{n.lead}</b> {n.text}</span>
        {canEdit ? <button type="button" className={SECONDARY} onClick={() => onNew(n)} aria-label={`New scenario: ${n.term.label}`} data-testid={`estimate-renew-${n.key}`}>New scenario</button> : null}
      </li>))}</ul></div>
  );
}
const SourceLine = ({ source, on }) => <span>{source?.url ? <a className="underline" href={source.url} target="_blank" rel="noreferrer noopener">{source.label}</a> : source?.label ?? 'No edition for this period'}{on ? <span className={`block font-mono text-[11.5px] ${MUTED}`}>read {on}</span> : null}</span>;

function Assumptions({ s, phone, canEdit, onChange }) {
  const last = s.inputs.periods.length - 1, windows = s.calculation.warnings.find((w) => w.code === 'windows_differ');
  const change = (t) => (canEdit ? <button type="button" className={TEXT_BTN} onClick={() => onChange(t)} aria-label={`Change this value: ${t.label}`} data-testid={`estimate-change-${t.key}`}>Change this value</button> : null);
  const state = (t) => { const x = termState(t); return <Pill tone={x.key} glyph={x.glyph} word={x.word} />; };
  const changed = (t) => (s.change?.term === t.key ? <Pill tone="change" glyph="✎" word={`Changed from ${s.change.old == null ? 'Not recorded' : resultText({ kind: 'value', value: s.change.old })}`} /> : null);
  return (
    <section className={CARD} data-testid="estimate-assumptions"><h4 className={H2}>Assumptions</h4>
      {phone ? <ul className="m-0 grid list-none gap-3 p-0">{s.inputs.terms.map((t) => <li key={t.key} className={`grid gap-1 rounded-lg border border-axal-hairline p-3 text-[13px] dark:border-gray-700 ${INK}`} data-testid="estimate-term"><span className="flex flex-wrap items-center justify-between gap-2"><b>{t.label}</b>{state(t)}</span><Figure result={termValue(t, last)} unit={t.percent ? '%' : t.unit} />{changed(t)}<span className={MUTED}>{t.source.label} · read {t.read_on} · {t.geography} · {t.window}</span><span className={MUTED}>{t.rationale}</span>{change(t)}</li>)}</ul> : (
        <div className="overflow-x-auto"><table className={`w-full border-collapse text-left text-[12.5px] ${INK}`}><caption className="sr-only">Assumptions for {s.calculation.period}</caption><thead><tr className="bg-axal-ground dark:bg-gray-800">{['Assumption', 'Value', 'Unit · grain', 'Geography · window', 'Source · date read', 'Rationale', 'State'].map((x) => <th key={x} scope="col" className="px-2 py-1.5">{x}</th>)}</tr></thead>
          <tbody>{s.inputs.terms.map((t) => <tr key={t.key} className="border-b border-axal-hairline align-top dark:border-gray-800" data-testid="estimate-term"><th scope="row" className="px-2 py-2">{t.label}</th><td className="px-2 py-2"><span className="grid justify-items-start gap-1"><Figure result={termValue(t, last)} unit={t.percent ? '%' : ''} />{changed(t)}{change(t)}</span></td><td className="px-2 py-2">{t.unit}<span className={`block ${MUTED}`}>grain {t.grain}</span></td><td className="px-2 py-2">{t.geography}<span className={`block ${MUTED}`}>window {t.window}</span></td><td className="px-2 py-2"><SourceLine source={t.source} on={t.read_on} /></td><td className={`px-2 py-2 ${MUTED}`}>{t.rationale}</td><td className="px-2 py-2">{state(t)}</td></tr>)}</tbody></table></div>)}
      {windows ? <p className={`m-0 ${MUTED}`} data-testid="estimate-windows">The windows differ ({windows.windows.join(', ')}). They are shown, not converted.</p> : null}
    </section>
  );
}

function Cross({ s, phone }) {
  const [view, setView] = useState('Table');
  const c = s.calculation, unit = s.estimate.unit;
  const max = Math.max(0, ...c.periods.flatMap((p) => [p.bottom_up.value, p.top_down.value]).filter((v) => v != null).map(Number));
  const bar = (r, look, label) => (r.value == null ? <span className="flex items-center gap-2"><Figure result={r} /><span className="sr-only">{label}</span></span> : <span className="flex items-center gap-2"><span aria-hidden="true" className={`h-3.5 rounded-sm ${look}`} style={{ width: `${max ? Math.max(1, (Number(r.value) / max) * 60) : 1}%` }} /><span className={`font-mono text-[12px] ${INK}`}>{resultText(r)}</span></span>);
  return (
    <section className={CARD} data-testid="estimate-cross"><div className="flex flex-wrap items-center justify-between gap-2"><h4 className={H2}>Top-down cross-check over {c.periods.length} periods</h4><span className="flex gap-1.5">{['Chart', 'Table'].map((v) => <button key={v} type="button" aria-pressed={view === v} className={view === v ? PRIMARY : SECONDARY} onClick={() => setView(v)}>{v}</button>)}</span></div>
      {view === 'Chart' ? (<div className="grid gap-3" data-testid="estimate-cross-chart"><p className={`m-0 ${MUTED}`}>Bottom-up is solid, top-down is outlined. {crossSummary(c, unit)}</p>{c.periods.map((p) => <div key={p.period} className="grid gap-1"><b className={`text-[12.5px] ${INK}`}>{p.period}</b>{bar(p.bottom_up, 'bg-axal-violet dark:bg-violet-300', 'Bottom-up')}{bar(p.top_down, 'border-2 border-axal-violet dark:border-violet-300', 'Top-down')}</div>)}</div>)
        : phone ? <ul className="m-0 grid list-none gap-2 p-0">{c.periods.map((p) => <li key={p.period} className={`grid gap-1 border-t border-axal-hairline pt-2 text-[13px] dark:border-gray-800 ${INK}`} data-testid="estimate-period"><b>{p.period}</b><span>Bottom-up <Figure result={p.bottom_up} /></span><span>Top-down <Figure result={p.top_down} /></span><Pill {...periodResult(p)} /></li>)}</ul>
          : <div className="overflow-x-auto"><table className={`w-full border-collapse text-left text-[12.5px] ${INK}`}><caption className="sr-only">Bottom-up against top-down, {unit}</caption><thead><tr className="bg-axal-ground dark:bg-gray-800">{['Period', 'Bottom-up', 'Top-down (industry total × share)', 'Gap', 'Top-down source and date', 'Result'].map((x) => <th key={x} scope="col" className="px-2 py-1.5">{x}</th>)}</tr></thead><tbody>{c.periods.map((p, i) => <tr key={p.period} className="border-b border-axal-hairline align-top dark:border-gray-800" data-testid="estimate-period"><th scope="row" className="px-2 py-2">{p.period}</th><td className="px-2 py-2"><Figure result={p.bottom_up} /></td><td className="px-2 py-2"><Figure result={p.top_down} /></td><td className="px-2 py-2 font-mono">{gapWords(p.gap_percent) ?? 'No gap to give'}</td><td className="px-2 py-2"><SourceLine source={s.inputs.top_down[i].source} on={s.inputs.top_down[i].read_on} /></td><td className="px-2 py-2"><Pill {...periodResult(p)} /></td></tr>)}</tbody></table></div>}
    </section>
  );
}

/** RMC-02: the changed scenario beside the one it came from, and what reproduces it. */
function Recipe({ s, parent }) {
  const t = s.inputs.terms.find((x) => x.key === s.change.term);
  return (
    <section className={CARD} data-testid="estimate-recipe"><h4 className={H2}>S-{s.parent.number} and S-{s.number} compared</h4>
      {parent.error ? <Problem read={parent} what={`S-${s.parent.number}`} /> : !parent.value ? <DataState state="loading" what={`S-${s.parent.number}`} /> : (
        <div className="overflow-x-auto"><table className={`w-full border-collapse text-left text-[12.5px] ${INK}`}><thead><tr className="bg-axal-ground dark:bg-gray-800">{['Term', `S-${s.parent.number}`, `S-${s.number}`, 'Changed'].map((x) => <th key={x} scope="col" className="px-2 py-1.5">{x}</th>)}</tr></thead><tbody>
          {s.inputs.terms.map((x, i) => <tr key={x.key} className="border-b border-axal-hairline dark:border-gray-800"><th scope="row" className="px-2 py-2">{x.label}</th><td className="px-2 py-2"><Figure result={termValue(parent.value.scenario.inputs.terms[i])} unit={x.percent ? '%' : ''} /></td><td className="px-2 py-2"><Figure result={termValue(x)} unit={x.percent ? '%' : ''} /></td><td className="px-2 py-2">{x.key === s.change.term ? <b>✎ Yes, changed</b> : 'No'}</td></tr>)}
          <tr><th scope="row" className="px-2 py-2">Market size</th><td className="px-2 py-2"><Figure result={parent.value.scenario.calculation.base} /></td><td className="px-2 py-2"><Figure result={s.calculation.base} /></td><td className="px-2 py-2">Follows from {t?.label}</td></tr></tbody></table></div>)}
      <p className={`m-0 text-[12.5px] ${INK}`}><b>Reproduce S-{s.number}:</b> parent S-{s.parent.number}, input version IV-{s.input.version}, change {t?.label} from {s.change.old == null ? 'Not recorded' : resultText({ kind: 'value', value: s.change.old })} to {resultText({ kind: 'value', value: s.change.value })}, source {s.change.source.label} read {s.change.read_on}, formula {s.inputs.formula}. Fingerprint <span className="break-all font-mono">{s.fingerprint.slice(0, 16)}</span>.</p>
      <p className={`m-0 ${MUTED}`}>{s.change.rationale}{s.author ? ` · ${s.author}` : ''}</p>
    </section>
  );
}

function EstimateSheetPage({ project, uid, scenarioUid, peersUid, archived, api, phone }) {
  const go = useNavigate();
  const est = useRead(() => api.read(project, uid), uid);
  const e = est.value?.estimate;
  const at = scenarioUid && e?.scenarios.some((x) => x.uid === scenarioUid) ? scenarioUid : e?.scenarios[0]?.uid ?? null;
  const sc = useRead(() => api.scenario(project, uid, at), at);
  const s = sc.value?.scenario;
  const parent = useRead(() => api.scenario(project, uid, s.parent.uid), s?.parent?.uid ?? null);
  const peers = useRead(() => api.benchmark(project, uid, peersUid), peersUid);
  const [open, setOpen] = useState(null);
  const [said, setSaid] = useState('');
  const saved = (line) => (r) => { setOpen(null); setSaid(line); est.retry(); go(estimateHref(project, uid, r?.scenario_uid ? { scenario: r.scenario_uid } : { scenario: at, peers: r?.benchmark?.uid })); };
  const exportCsv = async () => { try { await api.exportCsv(project, uid, at); } catch (x) { setSaid(x?.message || 'The file could not be made. Nothing changed.'); } };
  const back = <Link className={TEXT_BTN} to={studyHref(project, 'size')}>All estimates in this study</Link>;
  if (est.error) return <section className={CARD} data-testid="estimate-unreadable"><Problem read={est} what="This estimate" />{back}</section>;
  if (!e) return <section className={CARD}><DataState state="loading" size="block" what="This estimate" /></section>;
  const hold = s ? reportHold(s) : null, input = e.inputs.find((x) => x.uid === s?.input.uid);
  return (
    <div className="grid min-w-0 gap-4" data-testid="estimate-sheet">
      <div className="flex flex-wrap items-start justify-between gap-3"><div className="grid min-w-0 gap-1">{back}<span className={DT}>Market estimate</span><h3 className={`m-0 text-[20px] font-extrabold ${INK}`}>{e.title}</h3>
        <p className={`m-0 ${MUTED}`}>{s ? <>Input version <b className={INK}>IV-{s.input.version}</b>{input ? `, frozen on ${input.frozen_at.slice(0, 10)}` : ''} · formula <b className={INK}>{s.inputs.formula}</b> · </> : null}currency <b className={INK}>{e.currency}</b> · unit <b className={INK}>{e.unit}</b></p></div>
        <button type="button" className={SECONDARY} disabled={!s} onClick={exportCsv} data-testid="estimate-export">Export CSV</button></div>
      <p role="status" className={said ? `m-0 text-[13px] ${INK}` : 'sr-only'} data-testid="estimate-said">{said}</p>
      <nav aria-label="Scenarios" className="flex flex-wrap items-center gap-2"><span className={DT}>Scenario</span>{e.scenarios.map((x) => <Link key={x.uid} to={estimateHref(project, uid, { scenario: x.uid })} aria-current={x.uid === at ? 'page' : undefined} className={x.uid === at ? `${SECONDARY} border-2 border-axal-violet dark:border-violet-400` : SECONDARY} data-testid={`estimate-scenario-${x.number}`}>{scenarioName(x, s?.inputs.terms)}</Link>)}<span className={MUTED}>Changing any assumption creates a new scenario. No scenario is overwritten.</span></nav>
      {sc.error ? <section className={CARD} data-testid="estimate-scenario-unreadable"><Problem read={sc} what="This calculation" /></section> : !s ? <section className={CARD}><DataState state="loading" size="block" what="This calculation" /></section> : (<>
        {hold ? <p className="m-0 flex items-start gap-2 rounded-lg border border-dashed border-red-700 bg-red-50 px-3 py-2 text-[13px] text-red-800 dark:bg-red-950 dark:text-red-200" data-testid="estimate-hold"><span aria-hidden="true">⊘</span>{hold}</p> : null}
        <SourceNotices s={s} canEdit={!archived} onNew={(n) => setOpen({ kind: 'change', term: n.term, start: n.kind === 'stale' ? newerEdition(n.term) : null })} />
        <div className="grid gap-4 lg:grid-cols-3"><Equation s={s} /><Sensitivity s={s} /></div>
        {s.change ? <Recipe s={s} parent={parent} /> : null}
        <Assumptions s={s} phone={phone} canEdit={!archived} onChange={(t) => setOpen({ kind: 'change', term: t })} />
        <Cross s={s} phone={phone} />
      </>)}
      <section className={CARD} data-testid="estimate-benchmarks"><div className="flex flex-wrap items-center justify-between gap-2"><h4 className={H2}>Peer comparisons</h4>{archived ? null : <button type="button" className={SECONDARY} onClick={() => setOpen({ kind: 'peers' })} data-testid="estimate-new-comparison">Compare with peers</button>}</div>
        {e.benchmarks.length ? <ul className="m-0 list-none p-0">{e.benchmarks.map((b) => <li key={b.uid} className={`flex flex-wrap items-center justify-between gap-2 border-t border-axal-hairline py-2 text-[13px] dark:border-gray-800 ${INK}`}><span>{b.metric} · {b.counts.compared} of {b.counts.tracked} compared</span><span className="flex flex-wrap items-center gap-3"><span>Median <Figure result={b.median} unit={b.unit} /></span><Link className={SECONDARY} to={estimateHref(project, uid, { scenario: at, peers: b.uid })}>Open peers</Link></span></li>)}</ul> : <p className={`m-0 ${MUTED}`}>No peer comparison yet.</p>}</section>
      {open?.kind === 'change' ? <ChangeSheet scenario={s} term={open.term} start={open.start} next={Math.max(...e.scenarios.map((x) => x.number)) + 1} api={api} project={project} onClose={() => setOpen(null)} onSaved={saved(`New scenario created. S-${s.number} is unchanged.`)} /> : null}
      {open?.kind === 'peers' ? <NewComparisonSheet api={api} project={project} estimateUid={uid} onClose={() => setOpen(null)} onSaved={saved('Comparison saved.')} /> : null}
      {peersUid ? <EstimateDrawer read={peers} phone={phone} inputVersion={s?.input.version} onClose={() => go(estimateHref(project, uid, { scenario: at }))} onExport={exportCsv} /> : null}
    </div>
  );
}

function EstimateList({ project, archived, api }) {
  const read = useRead(() => api.list(project), project);
  const go = useNavigate();
  const [open, setOpen] = useState(false);
  const rows = read.value?.estimates;
  return (
    <section className={CARD} data-testid="estimate-list"><div className="flex flex-wrap items-center justify-between gap-2"><h3 className={H2}>Market estimates</h3>{archived || !rows ? null : <button type="button" className={SECONDARY} onClick={() => setOpen(true)} data-testid="estimate-new-open">New estimate</button>}</div>
      <p className={`m-0 ${MUTED}`}>Dated assumptions that multiply to a market size, checked top-down and against peers. The same inputs always give the same figures.</p>
      {read.error ? <Problem read={read} what="This study’s estimates" /> : !rows ? <DataState state="loading" what="This study’s estimates" /> : rows.length ? <ul className="m-0 list-none p-0">{rows.map((r) => <li key={r.uid} className={`flex flex-wrap items-center justify-between gap-2 border-t border-axal-hairline py-2 text-[13px] dark:border-gray-800 ${INK}`}><span><b>{r.title}</b><span className={`block ${MUTED}`}>{r.currency} · {r.unit} · {r.scenarios} {r.scenarios === 1 ? 'scenario' : 'scenarios'}</span></span><Link className={SECONDARY} to={estimateHref(project, r.uid)} data-testid="estimate-open" aria-label={`Open ${r.title}`}>Open</Link></li>)}</ul> : <p className={`m-0 text-[13px] ${INK}`} data-testid="estimate-none">No estimate yet. Each assumption needs a value, a unit, a grain, a geography, a window and a dated source.</p>}
      {open ? <NewEstimateSheet api={api} project={project} onClose={() => setOpen(false)} onSaved={(r) => go(estimateHref(project, r.estimate_uid))} /> : null}
    </section>
  );
}

/** Which of the two the address asks for. `api` is passed by tests. */
export default function MarketEstimates({ projectUid, archived = false, api = marketEstimatesApi }) {
  const [q] = useSearchParams();
  const phone = usePhoneWidth('(max-width: 1023px)');
  const uid = q.get('estimate');
  return uid ? <EstimateSheetPage key={uid} project={projectUid} uid={uid} scenarioUid={q.get('scenario')} peersUid={q.get('peers')} archived={archived} api={api} phone={phone} /> : <EstimateList project={projectUid} archived={archived} api={api} />;
}
