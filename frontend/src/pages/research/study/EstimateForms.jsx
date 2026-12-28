/** D10626 part 3 (#10626, RMC-02, RMC-05, RMC-06): the forms an estimate is made with. Each saves one record; a refusal stays in the form with everything typed. */
import React, { useEffect, useId, useState } from 'react';
import { Sheet } from '../../../ui';
import { DT, INPUT, MUTED, PRIMARY, SECONDARY, TEXT_BTN } from './StudyParts.jsx';
import { CURRENCY_CODES } from '../../../lib/money.js';
import {
  FACTS, blankChange, blankComparison, blankEstimate, blankPeer, blankTerm, changeBody, changeHold, comparisonBody, estimateBody, linkable, resultText, termValue,
} from './estimateModel.js';

const LABEL = 'grid min-w-0 content-start gap-1 text-[12px] font-bold text-axal-ink dark:text-gray-100';
const BOX = 'grid gap-3 rounded-lg border border-axal-hairline p-3 dark:border-gray-700';
function F({ label, hint = null, value, onChange, testId, children, ...rest }) {
  const p = { className: INPUT, value, onChange: (e) => onChange(e.target.value), 'data-testid': testId, ...rest };
  return <label className={LABEL}>{label}{hint ? <span className={`font-normal ${MUTED}`}>{hint}</span> : null}{children ? <select {...p}>{children}</select> : rest.rows ? <textarea {...p} /> : <input {...p} />}</label>;
}
const Check = ({ label, checked, onChange }) => <label className="flex min-h-[44px] items-center gap-2 text-[12.5px] text-axal-ink sm:min-h-0 dark:text-gray-100"><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />{label}</label>;
/** The Library read once for a form. Not being able to read it never stops a save: a source may name no document. */
function useLibrary(api) {
  const [n, again] = useState(0);
  const [state, set] = useState({});
  useEffect(() => {
    let live = true;
    set({});
    Promise.resolve().then(() => api.library()).then((r) => { if (live) set(Array.isArray(r?.items) ? { docs: linkable(r.items) } : { failed: true }); }, () => { if (live) set({ failed: true }); });
    return () => { live = false; };
  }, [api, n]);
  return { ...state, retry: () => again((x) => x + 1) };
}
/** Part 4: which Library document a source is, if it is one. */
function LibraryPick({ library, value, onChange, testId }) {
  const { docs, failed, retry } = library;
  const known = !value || docs?.some((d) => d.uid === value);
  return (
    <div className="grid min-w-0 content-start gap-1">
      <F label="Library document, if it is one" hint={docs && !docs.length && !value ? 'Your Library holds no document you can link.' : 'Linked, it is marked here when the document changes or is withdrawn.'} value={value} onChange={onChange} testId={testId}>
        <option value="">{docs || failed ? 'Not linked' : 'Reading your Library…'}</option>
        {known ? null : <option value={value}>The document linked now</option>}
        {(docs ?? []).map((d) => <option key={d.uid} value={d.uid}>{d.title}</option>)}
      </F>
      {failed ? <span role="status" className={MUTED} data-testid={`${testId}-failed`}>Your Library could not be read, so no other document can be linked now. You can still save. <button type="button" className={TEXT_BTN} onClick={retry}>Try again</button></span> : null}
    </div>
  );
}
const today = () => new Date().toISOString().slice(0, 10);

/** One sheet that saves once. `hold` says why it cannot yet. */
export function SaveSheet({ title, sub, action, hold = null, onSave, onClose, width = 560, wide = false, testId, children }) {
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState('');
  const id = useId();
  const go = async () => {
    if (hold || busy) return;
    setBusy(true); setRefusal('');
    try { await onSave(); } catch (e) { setRefusal(e?.message || 'This was not saved. What you typed is still here.'); setBusy(false); }
  };
  return (
    <Sheet label={title} title={title} sub={sub} onClose={() => { if (!busy) onClose(); }} width={width} wide={wide} testId={testId} footer={(
      <div className="flex flex-col gap-2">
        {refusal ? <p role="alert" className="m-0 text-[12.5px] text-red-700 dark:text-red-300" data-testid={`${testId}-refusal`}>{refusal}</p> : null}
        {hold ? <p id={id} className={`m-0 ${MUTED}`} data-testid={`${testId}-hold`}>{hold}</p> : null}
        <div className="flex flex-wrap justify-end gap-2"><button type="button" className={SECONDARY} disabled={busy} onClick={onClose}>Cancel</button>
          <button type="button" className={hold ? `${SECONDARY} cursor-not-allowed border-dashed` : PRIMARY} disabled={busy} aria-disabled={hold ? 'true' : undefined} aria-describedby={hold ? id : undefined} onClick={go} data-testid={`${testId}-save`}>{busy ? 'Saving…' : action}</button></div>
      </div>
    )}>
      <div className="grid gap-4 px-5 py-4">{children}</div>
    </Sheet>
  );
}

/** RMC-02: one assumption changed. The scenario it starts from is never touched. */
export function ChangeSheet({ scenario, term, start = null, next, api, project, onClose, onSaved }) {
  const [f, set] = useState(() => ({ ...blankChange(), ...start }));
  const library = useLibrary(api);
  const put = (k) => (v) => set((x) => ({ ...x, [k]: v }));
  const was = resultText(termValue(term), term.percent ? '%' : term.unit);
  return (
    <SaveSheet title={`Change ${term.label}`} sub={`This creates S-${next}. S-${scenario.number} stays exactly as it is, with input version IV-${scenario.input.version}.`} action={`Create scenario S-${next}`} hold={changeHold(f)} onClose={onClose} testId="estimate-change"
      onSave={async () => onSaved(await api.addScenario(project, scenario.estimate.uid, scenario.uid, changeBody(term.key, f)))}>
      <p className={`m-0 ${MUTED}`}>Now {was} · grain {term.grain} · {term.geography} · {term.window}</p>
      <F label={`New value${term.percent ? ' (%)' : ''}`} inputMode="decimal" value={f.value} onChange={put('value')} testId="estimate-change-value" />
      <div className="grid gap-3 sm:grid-cols-2"><F label="Source’s low, if stated" inputMode="decimal" value={f.low} onChange={put('low')} /><F label="Source’s high, if stated" inputMode="decimal" value={f.high} onChange={put('high')} /></div>
      <F label="Source (required)" maxLength={300} value={f.source} onChange={put('source')} testId="estimate-change-source" />
      <F label="Its address, if any" type="url" placeholder="https://" value={f.url} onChange={put('url')} />
      <LibraryPick library={library} value={f.doc} onChange={put('doc')} testId="estimate-change-doc" />
      <F label="The day you read it (required)" type="date" max={today()} value={f.read_on} onChange={put('read_on')} testId="estimate-change-read" />
      <F label="Rationale (required)" rows={3} maxLength={1000} value={f.rationale} onChange={put('rationale')} testId="estimate-change-why" />
    </SaveSheet>
  );
}

const setAt = (list, i, patch) => list.map((x, n) => (n === i ? { ...x, ...patch } : x));

/** A new estimate: its assumptions multiply to the market size, over three periods, with a top-down figure beside each. */
export function NewEstimateSheet({ api, project, onClose, onSaved }) {
  const [f, set] = useState(blankEstimate);
  const library = useLibrary(api);
  const put = (k) => (v) => set((x) => ({ ...x, [k]: v }));
  const term = (i, patch) => set((x) => ({ ...x, terms: setAt(x.terms, i, patch) }));
  const top = (i, patch) => set((x) => ({ ...x, top: setAt(x.top, i, patch) }));
  const period = (i) => f.periods[i] || `Period ${i + 1}`;
  const hold = !f.title.trim() ? 'Name the estimate.' : !f.unit.trim() ? 'Say what the market size is measured in.' : f.periods.some((p) => !p.trim()) ? 'Name the three periods, oldest first.' : f.terms.some((t) => !t.label.trim() || !t.source.trim() || !t.read_on || !t.rationale.trim()) ? 'Each assumption needs a name, a source, the day it was read and a rationale.' : null;
  return (
    <SaveSheet title="New market estimate" sub="Your assumptions multiply to the market size. Saving freezes them as input version IV-1." action="Freeze and calculate" hold={hold} wide onClose={onClose} testId="estimate-new" onSave={async () => onSaved(await api.create(project, estimateBody(f)))}>
      <div className="grid gap-3 sm:grid-cols-3"><F label="Estimate" maxLength={200} value={f.title} onChange={put('title')} testId="estimate-new-title" />
        <F label="Currency" value={f.currency} onChange={put('currency')}>{CURRENCY_CODES.map((c) => <option key={c} value={c}>{c}</option>)}</F>
        <F label="Market size is measured in" placeholder="Such as EUR per year" maxLength={120} value={f.unit} onChange={put('unit')} testId="estimate-new-unit" /></div>
      <fieldset className={BOX}><legend className={DT}>Three periods, oldest first</legend><div className="grid gap-3 sm:grid-cols-3">{f.periods.map((p, i) => <F key={i} label={i === 2 ? 'Period 3, the one you estimate' : `Period ${i + 1}`} maxLength={40} value={p} onChange={(v) => set((x) => ({ ...x, periods: x.periods.map((q, n) => (n === i ? v : q)) }))} testId={`estimate-new-period-${i}`} />)}</div></fieldset>
      {f.terms.map((t, i) => (
        <fieldset key={i} className={BOX} data-testid="estimate-new-term"><legend className={DT}>Assumption {i + 1}</legend>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <F label="Name" maxLength={120} value={t.label} onChange={(v) => term(i, { label: v })} testId={`estimate-term-label-${i}`} />
            <F label="Unit" maxLength={80} value={t.unit} onChange={(v) => term(i, { unit: v })} testId={`estimate-term-unit-${i}`} />
            <F label="Grain" hint="What one row counts" maxLength={80} value={t.grain} onChange={(v) => term(i, { grain: v })} testId={`estimate-term-grain-${i}`} />
            <F label="Geography" maxLength={120} value={t.geography} onChange={(v) => term(i, { geography: v })} testId={`estimate-term-geo-${i}`} />
            <F label="Window" hint="Such as FY2026" maxLength={80} value={t.window} onChange={(v) => term(i, { window: v })} testId={`estimate-term-window-${i}`} />
            <Check label="This is a percentage" checked={t.percent} onChange={(v) => term(i, { percent: v })} />
          </div>
          <div className="grid gap-3 sm:grid-cols-3">{t.values.map((v, n) => <F key={n} label={period(n)} hint="Leave empty if not recorded" inputMode="decimal" value={v} onChange={(x) => term(i, { values: t.values.map((q, k) => (k === n ? x : q)) })} testId={`estimate-term-value-${i}-${n}`} />)}</div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <F label="Source’s low, if stated" inputMode="decimal" value={t.low} onChange={(v) => term(i, { low: v })} /><F label="Source’s high, if stated" inputMode="decimal" value={t.high} onChange={(v) => term(i, { high: v })} />
            <F label="Source" maxLength={300} value={t.source} onChange={(v) => term(i, { source: v })} testId={`estimate-term-source-${i}`} /><F label="Its address, if any" type="url" placeholder="https://" value={t.url} onChange={(v) => term(i, { url: v })} />
            <LibraryPick library={library} value={t.doc} onChange={(v) => term(i, { doc: v })} testId={`estimate-term-doc-${i}`} />
            <F label="The day you read it" type="date" max={today()} value={t.read_on} onChange={(v) => term(i, { read_on: v })} testId={`estimate-term-read-${i}`} />
            <Check label="This figure is disputed" checked={t.disputed} onChange={(v) => term(i, { disputed: v })} />
          </div>
          <F label="Rationale" rows={2} maxLength={1000} value={t.rationale} onChange={(v) => term(i, { rationale: v })} testId={`estimate-term-why-${i}`} />
          {f.terms.length > 1 ? <button type="button" className={`${TEXT_BTN} justify-self-start`} onClick={() => set((x) => ({ ...x, terms: x.terms.filter((_, n) => n !== i) }))}>Remove assumption {i + 1}</button> : null}
        </fieldset>
      ))}
      {f.terms.length < 8 ? <button type="button" className={`${SECONDARY} justify-self-start`} onClick={() => set((x) => ({ ...x, terms: [...x.terms, blankTerm()] }))} data-testid="estimate-add-term">Add an assumption</button> : null}
      <fieldset className={BOX}><legend className={DT}>Top-down cross-check</legend><p className={`m-0 ${MUTED}`}>An industry total and your share of it. Leave a period empty when no edition covers it; it reads Not recorded.</p>
        {f.top.map((x, i) => <div key={i} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5" role="group" aria-label={`Top-down, ${period(i)}`}><F label={`${period(i)} · industry total`} inputMode="decimal" value={x.total} onChange={(v) => top(i, { total: v })} testId={`estimate-top-total-${i}`} /><F label="Share %" inputMode="decimal" value={x.share} onChange={(v) => top(i, { share: v })} testId={`estimate-top-share-${i}`} /><F label="Source" value={x.source} onChange={(v) => top(i, { source: v })} testId={`estimate-top-source-${i}`} /><F label="Its address, if any" type="url" value={x.url} onChange={(v) => top(i, { url: v })} /><F label="Read on" type="date" max={today()} value={x.read_on} onChange={(v) => top(i, { read_on: v })} testId={`estimate-top-read-${i}`} /></div>)}
      </fieldset>
    </SaveSheet>
  );
}

/** A comparison: the six facts to match, then each peer as it was read. The Worker decides which are compared. */
export function NewComparisonSheet({ api, project, estimateUid, onClose, onSaved }) {
  const [f, set] = useState(blankComparison);
  const peer = (i, patch) => set((x) => ({ ...x, peers: setAt(x.peers, i, patch) }));
  const fact = (k, label, value, onChange, testId) => (k === 'scope' ? <F key={k} label="Gross or net" value={value} onChange={onChange} testId={testId}><option value="">Not recorded</option><option value="gross">Gross</option><option value="net">Net</option></F> : <F key={k} label={label} maxLength={80} value={value} onChange={onChange} testId={testId} />);
  const hold = !f.metric.trim() ? 'Name the metric.' : FACTS.some(([k]) => !f.terms[k].trim()) ? 'Give all six facts a peer must match.' : f.peers.some((p) => !p.name.trim() || !p.source.trim() || !p.read_on) ? 'Each peer needs a name, a source and the day it was read.' : null;
  return (
    <SaveSheet title="New peer comparison" sub="Peers are compared only when all six facts match. Nothing is converted." action="Save comparison" hold={hold} wide onClose={onClose} testId="comparison-new" onSave={async () => onSaved(await api.addBenchmark(project, estimateUid, comparisonBody(f)))}>
      <div className="grid gap-3 sm:grid-cols-2"><F label="Metric" maxLength={160} value={f.metric} onChange={(v) => set((x) => ({ ...x, metric: v }))} testId="comparison-metric" /><F label="Unit" maxLength={80} value={f.unit} onChange={(v) => set((x) => ({ ...x, unit: v }))} testId="comparison-unit" /></div>
      <fieldset className={BOX}><legend className={DT}>Facts a peer must match</legend><div className="grid gap-3 sm:grid-cols-3">{FACTS.map(([k, l]) => fact(k, l, f.terms[k], (v) => set((x) => ({ ...x, terms: { ...x.terms, [k]: v } })), `comparison-fact-${k}`))}</div></fieldset>
      {f.peers.map((p, i) => (
        <fieldset key={i} className={BOX} data-testid="comparison-peer"><legend className={DT}>Peer {i + 1}</legend>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"><F label="Name" maxLength={200} value={p.name} onChange={(v) => peer(i, { name: v })} testId={`peer-name-${i}`} /><F label="Figure" inputMode="decimal" value={p.value} onChange={(v) => peer(i, { value: v })} testId={`peer-value-${i}`} />
            {FACTS.map(([k, l]) => fact(k, l, p[k], (v) => peer(i, { [k]: v }), `peer-${k}-${i}`))}
            <F label="Source" maxLength={300} value={p.source} onChange={(v) => peer(i, { source: v })} testId={`peer-source-${i}`} /><F label="Its address, if any" type="url" value={p.url} onChange={(v) => peer(i, { url: v })} /><F label="Read on" type="date" max={today()} value={p.read_on} onChange={(v) => peer(i, { read_on: v })} testId={`peer-read-${i}`} /></div>
          <div className="flex flex-wrap gap-4"><Check label="A pooled or published group figure" checked={p.pooled} onChange={(v) => peer(i, { pooled: v })} /><Check label="Disputed" checked={p.disputed} onChange={(v) => peer(i, { disputed: v })} />
            <button type="button" className={TEXT_BTN} onClick={() => set((x) => ({ ...x, peers: [...x.peers.slice(0, i + 1), { ...p, name: '', value: '' }, ...x.peers.slice(i + 1)] }))}>Copy its facts to another peer</button>
            {f.peers.length > 1 ? <button type="button" className={TEXT_BTN} onClick={() => set((x) => ({ ...x, peers: x.peers.filter((_, n) => n !== i) }))}>Remove peer {i + 1}</button> : null}</div>
        </fieldset>
      ))}
      <button type="button" className={`${SECONDARY} justify-self-start`} onClick={() => set((x) => ({ ...x, peers: [...x.peers, blankPeer()] }))} data-testid="comparison-add-peer">Add a peer</button>
    </SaveSheet>
  );
}
