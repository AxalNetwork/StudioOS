/** D7733 · RST-21/22. Drafts hold entered inputs. Only Worker replies supply figures and formula words. */
import React, { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { marketSizingApi } from '../../../../lib/api/marketSizing.js';
import { researchStudyRefsApi } from '../../../../lib/api/researchStudyRefs.js';
import { formatMinor, majorToMinor } from '../../../../lib/money.js';
import { DataState, StateChip } from '../../../../ui/Honesty.jsx';
import { CARD, H2, INPUT, MUTED, PRIMARY, SECONDARY } from '../StudyParts.jsx';
import { studyHref, ventureCase } from '../studyModel.js';
import MarketEstimates from '../MarketEstimates.jsx';

const FIELDS = {
  population: ['Eligible accounts', 'accounts'],
  acv: ['Revenue per account', 'per account'],
  samPct: ['Serviceable share', '%'],
  winRate: ['Win rate', '%'],
  capacity: ['Sales capacity', 'deals per month'],
  horizonMonths: ['Time horizon', 'months'],
  salesCycleMonths: ['Sales cycle', 'months'],
  retentionPct: ['Retention share', '%'],
};
const OPTIONAL = { tamOverride: ['Total market override', 'millions'], topDownTotal: ['Top-down check', 'millions'] };
const names = { base: 'Base', low: 'Low', high: 'High' };
const labelOf = key => (FIELDS[key] || OPTIONAL[key])?.[0] ?? key;
const unitOf = key => (FIELDS[key] || OPTIONAL[key])?.[1];
const monetary = key => ['acv', 'tamOverride', 'topDownTotal'].includes(key);
const dated = key => monetary(key) || ['population', 'capacity'].includes(key);
const blank = { source: '', value: '', note: '', currency: 'USD' };
const money = (value, currency) => formatMinor(majorToMinor(value, currency), currency, { trimWhole: true }) ?? 'Not recorded';

async function observations(projectUid) {
  const refs = [];
  do {
    const page = await researchStudyRefsApi.list(projectUid, { limit: 100, offset: refs.length });
    if (!Array.isArray(page.refs) || !Number.isInteger(page.total)) throw new Error('Incomplete study references.');
    refs.push(...page.refs);
    if (refs.length >= page.total) break;
    if (!page.refs.length) throw new Error('Incomplete study references.');
  } while (true);
  return refs.filter(r => r.kind === 'market_observation');
}

function useRead(reader, key) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState({});
  useEffect(() => {
    let active = true;
    setState({});
    if (key == null) return;
    reader(key).then(value => { if (active) setState({ value }); },
      error => { if (active) setState({ error }); });
    return () => { active = false; };
  }, [reader, key, attempt]);
  return { ...state, retry: () => setAttempt(n => n + 1) };
}

function Problem({ error, what, retry }) {
  const refused = error.status >= 400 && error.status < 500 && error.status !== 429;
  return <DataState state={refused ? 'refused' : 'unavailable'} what={what}
    claim={error.message} onRetry={retry} announce="always" />;
}

function ReadState({ read, what }) {
  if (read.error) return <Problem error={read.error} what={what} retry={read.retry} />;
  return read.value === undefined ? <DataState state="loading" what={what} /> : null;
}

function Field({ label, value, onChange, children, ...attrs }) {
  const props = { className: INPUT, value: value ?? '', onChange: e => onChange(e.target.value), ...attrs };
  return <label className="grid min-w-0 gap-1 text-xs font-semibold">{label}
    {children ? <select {...props}>{children}</select> : <input {...props} />}
  </label>;
}

function inputBody(key, draft, year, observed) {
  const [kind, id] = draft.source.split(':');
  if (!kind) {
    if (draft.value.trim()) throw new Error(labelOf(key) + ' needs a source or an assumption note.');
    return null;
  }
  const obs = kind === 'observation' ? observed.find(r => r.pinned_version === id)?.pinned : null;
  let entry;
  if (kind === 'observation') {
    if (!obs) throw new Error('The selected observation is unavailable.');
    entry = { source: { kind, observation_id: Number(id) } };
  } else {
    if (!draft.value.trim()) throw new Error('Enter a value for ' + labelOf(key) + '.');
    if (kind === 'assumption' && !draft.note.trim()) throw new Error(labelOf(key) + ' needs an assumption note.');
    entry = { value: draft.value, source: kind === 'assumption' ? { kind, note: draft.note.trim() } : { kind, market_source_id: Number(id) } };
  }
  const period = obs?.period?.match(/^\d{4}/)?.[0] || draft.year || year;
  if (dated(key)) {
    entry.reference_year = period;
    if (period !== year && draft.yearReason?.trim()) entry.adjustment = { unadjusted: true, reason: draft.yearReason.trim() };
  }
  if (monetary(key)) {
    entry.currency = obs?.currency || draft.currency;
    if (entry.currency !== 'USD') {
      entry.conversion = { rate_date: draft.rateDate, rate: { value: draft.rate, source: { kind: 'assumption', note: draft.rateNote } } };
    }
  }
  return entry;
}

function EstimateEditor({ field, draft = blank, change, observed, sources, year, basis }) {
  const obs = observed.find(r => draft.source === 'observation:' + r.pinned_version)?.pinned;
  const currency = obs?.currency || draft.currency;
  const period = obs?.period?.match(/^\d{4}/)?.[0] || draft.year || year;
  const put = key => value => change({ ...draft, [key]: value });
  return <fieldset className="grid min-w-0 content-start gap-2 rounded-lg border border-axal-hairline p-3 dark:border-gray-700">
    <legend className="px-1 text-sm font-bold">{labelOf(field)}</legend>
    <Field label="Source" value={draft.source} onChange={source => change({ ...blank, source })}>
      <option value="">Choose a source</option><option value="assumption">Assumption</option>
      <optgroup label="Attached observations">{observed.map(r => <option key={r.uid} value={'observation:' + r.pinned_version}>
        {r.source_label} · {r.pinned.source_name} · {r.pinned.period}
      </option>)}</optgroup>
      <optgroup label="Venture market sources">{sources.map(s => <option key={s.id} value={'market_source:' + s.id}>{s.title}</option>)}</optgroup>
    </Field>
    {obs ? <p className={MUTED}>{obs.value ?? 'Not recorded'} {[obs.scale, obs.unit, obs.currency, obs.period].filter(Boolean).join(' · ')}</p>
      : <Field label={'Value · ' + unitOf(field) + (field === 'acv' ? ' · ' + basis : '')} value={draft.value} onChange={put('value')} placeholder="Not entered" />}
    {draft.source === 'assumption' && <Field label="Assumption note" value={draft.note} onChange={put('note')} maxLength={200} />}
    {dated(field) && !obs?.period && <Field label="Reference year" value={draft.year ?? year} onChange={put('year')}
      placeholder={year ? 'Model year · ' + year : 'Not entered'} maxLength={4} />}
    {!dated(field) && <p className={MUTED}>Model reference year · {year || 'Not entered'}</p>}
    {dated(field) && period && period !== year && <Field label="Reason to use this year unadjusted" value={draft.yearReason} onChange={put('yearReason')} />}
    {monetary(field) && !obs?.currency && <Field label="Input currency" value={currency} onChange={put('currency')} maxLength={3} />}
    {monetary(field) && currency !== 'USD' && <>
      <Field label={'USD per ' + currency} value={draft.rate} onChange={put('rate')} />
      <Field label="Exchange rate date" type="date" value={draft.rateDate} onChange={put('rateDate')} />
      <Field label="Exchange rate assumption note" value={draft.rateNote} onChange={put('rateNote')} />
    </>}
  </fieldset>;
}

function Estimates({ rows }) {
  return <ul className="grid gap-1 text-sm">{rows.map((e, i) => {
    const source = e.source_kind === 'assumption' ? 'Assumption' : e.source_title || e.source_name || 'Not labelled';
    const unit = monetary(e.input_key) ? unitOf(e.input_key) : e.unit;
    const value = e.original_value ?? e.value;
    return <li key={i} className="rounded-md border-l-2 border-axal-hairline pl-2 dark:border-gray-600">
      <b>{labelOf(e.input_key)} · </b>{monetary(e.input_key) ? money(value, e.currency) : value ?? 'Not recorded'} {unit}
      <div className={MUTED}>{[source, e.note, e.evidence?.period ?? e.reference_year].filter(v => v != null && v !== '').join(' · ')}</div>
      {e.evidence?.period && <div className={MUTED}>Observation · {[e.evidence.value, e.evidence.scale, e.evidence.unit, e.evidence.currency].filter(v => v != null).join(' ')}</div>}
      {e.conversion && <p className={MUTED}>Exchange rate · {e.conversion.rate} {e.conversion.to} per {e.conversion.from} · {e.conversion.rate_date}</p>}
      {e.adjustment && <p className={MUTED}>Reference year adjustment · {e.adjustment.from_year} to {e.adjustment.to_year} · {e.adjustment.reason || e.adjustment.factor}</p>}
      {e.source_kind === 'eadwyn_fill' && <p className={MUTED}>Accepted Eadwyn citation · {e.evidence?.citation?.quote}</p>}
      {e.used && <span className="font-semibold">Used{e.used_reason ? ' · ' + e.used_reason : ''}</span>}
      {e.superseded && <span> · Newer evidence available</span>}
    </li>;
  })}</ul>;
}

function Results({ record, preview = false }) {
  const base = preview ? record.result : record;
  const currency = base.currency;
  const title = preview ? 'Worker preview · Not saved' : 'Version ' + record.version_number;
  return <section className={CARD} aria-label={title}>
    <h3 className={H2}>{title}</h3>
    <p className={MUTED}>{base.reference_year} · {currency} per year · Formula version {base.formula_version}</p>
    {['low', 'base', 'high'].filter(k => record.scenarios[k]).map(k => {
      const s = record.scenarios[k];
      const formula = s.formula ?? (k === 'base' ? base.formula : null);
      return <section key={k} aria-label={names[k] + ' results'} className="grid gap-2">
        <h4 className="font-bold">{names[k]}</h4>
        <dl className="grid gap-2 sm:grid-cols-3">{[['Total market', s.computed_tam], ['Serviceable', s.sam], ['Obtainable', s.som]].map(([label, amount]) =>
          <div key={label} className="min-w-0 rounded-lg bg-axal-ground p-3 dark:bg-gray-800">
            <dt className={MUTED}>{label}</dt><dd className="break-words text-lg font-bold">{amount == null ? <DataState state="not_recorded" reason="No computed figure was returned." />
              : <>{money(amount, currency)} <StateChip kind="provisional" /></>}</dd>
          </div>)}</dl>
        {s.tam_override != null && <p><b>Total market override</b> · {money(s.tam_override, currency)} · {s.tam_override_reason} <StateChip kind="provisional" /></p>}
        {s.som_limit && <p className={MUTED}>Obtainable limit · {s.som_limit.replaceAll('_', ' ')}</p>}
        {formula?.length ? <details><summary>How it was computed</summary><ul>{formula.map(line => <li key={line}>{line}</li>)}</ul></details>
          : <DataState state="not_recorded" reason="The Worker returned no separate formula explanation for this scenario." />}
        {!!s.estimates?.length && <details open><summary>Saved inputs and sources</summary><Estimates rows={s.estimates} /></details>}
        {k === 'base' && !preview && !s.estimates?.length && record.inputs?.length > 0 &&
          <Estimates rows={record.inputs.map(e => ({ ...e, currency: monetary(e.input_key) ? currency : null }))} />}
      </section>;
    })}
    {record.order_flags?.map(f => <p key={f.scenario + f.figure}>{f.sentence}</p>)}
    {record.top_down && <section><h4 className={H2}>Top-down check</h4>
      <p>{money(record.top_down.tam, currency)} · Gap {money(record.top_down.gap, currency)} <StateChip kind="provisional" /></p>
      {record.top_down.estimates && <Estimates rows={record.top_down.estimates} />}</section>}
    {!preview && <section><h4 className={H2}>Sensitivity</h4>
      {record.sensitivity?.available ? <><ol className="list-decimal pl-5">{record.sensitivity.ranked.map(r =>
        <li key={r.input_key}>{labelOf(r.input_key)} · {money(r.som_at_low, currency)} to {money(r.som_at_high, currency)} · change {money(r.effect, currency)} <StateChip kind="provisional" /></li>)}</ol>
        {record.sensitivity.not_moved?.map(r => <p key={r.input_key}>{labelOf(r.input_key)} · {r.reason}</p>)}</>
        : <DataState state="not_recorded" reason={record.sensitivity?.reason ?? 'No ranking was returned.'} />}
    </section>}
    {record.limitation && <p className={MUTED}>{record.limitation}</p>}
  </section>;
}

function SizingSheet({ projectUid, data, venture, archived }) {
  const refs = useRead(observations, archived ? null : projectUid);
  const stored = useRead(marketSizingApi.sources, archived ? null : venture.id);
  const history = useRead(marketSizingApi.versions, venture.id);
  const observed = (refs.value ?? []).filter(r => r.state === 'ok');
  const [year, setYear] = useState('');
  const [segment, setSegment] = useState('');
  const [basis, setBasis] = useState('annual');
  const [range, setRange] = useState(false);
  const [tab, setTab] = useState('base');
  const [scenarios, setScenarios] = useState({ low: {}, base: {}, high: {} });
  const [topDown, setTopDown] = useState(blank);
  const [preview, setPreview] = useState(null);
  const [version, setVersion] = useState(null);
  const [error, setError] = useState(null);
  const [attached, setAttached] = useState(null);
  // Retain only the attachment address across a tab reload, never the venture's inputs or figures.
  const journalKey = 'study-sizing-attachment:' + projectUid + ':' + venture.id;
  const [pending, setPending] = useState(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(journalKey));
      return typeof saved?.uid === 'string' && Number.isInteger(saved.number) ? saved : null;
    } catch { return null; }
  });
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const lock = () => {
    if (active.current) return false;
    active.current = true;
    setBusy(true);
    setError(null);
    return true;
  };
  const unlock = () => { active.current = false; setBusy(false); };
  const clearPreview = () => { setPreview(null); setError(null); setAttached(null); };
  const scenario = scenarios[tab];
  const put = (key, value) => {
    clearPreview();
    setScenarios(old => ({ ...old, [tab]: { ...old[tab], [key]: value } }));
  };
  const persist = address => {
    setPending(address);
    try {
      if (address) sessionStorage.setItem(journalKey, JSON.stringify(address));
      else sessionStorage.removeItem(journalKey);
    } catch { /* In-memory recovery remains available for this visit. */ }
  };
  const attach = async address => {
    await researchStudyRefsApi.add(projectUid, { kind: 'sizing_version', topic: 'size',
      source_key: address.uid, segment_uid: address.segment || null });
    persist(null);
    setAttached(address.number);
  };
  async function retryAttach(address = pending) {
    if (!address || archived || !lock()) return;
    try { await attach(address); }
    catch (cause) { setError({ cause, what: 'Study attachment', retry: () => retryAttach(address) }); }
    finally { unlock(); }
  }
  async function openVersion(uid) {
    if (!lock()) return;
    setVersion(null);
    setPreview(null);
    try { setVersion((await marketSizingApi.version(venture.id, uid)).version); }
    catch (cause) { setError({ cause, what: 'Saved version', retry: () => openVersion(uid) }); }
    finally { unlock(); }
  }
  function requestBody() {
    if (!/^\d{4}$/.test(year)) throw new Error('Enter a four-digit model reference year.');
    const entries = {};
    for (const name of range ? ['low', 'base', 'high'] : ['base']) {
      const draft = scenarios[name];
      const inputs = {};
      for (const key of [...Object.keys(FIELDS), 'tamOverride']) {
        const first = inputBody(key, draft[key] ?? blank, year, observed);
        const conflict = draft.conflicts?.[key];
        if (conflict) {
          const entries = [first, inputBody(key, conflict.other, year, observed)];
          if (entries.some(e => !e) || !['0', '1'].includes(conflict.used) || !conflict.reason.trim()) {
            throw new Error(labelOf(key) + ' needs both estimates, the one used, and a reason.');
          }
          inputs[key] = { estimates: entries.map((e, i) => ({ ...e, used: String(i) === conflict.used })), used_reason: conflict.reason.trim() };
        } else if (first) inputs[key] = first;
      }
      if (inputs.tamOverride && !draft.reason?.trim()) throw new Error(names[name] + ' needs a reason for its override.');
      entries[name] = { inputs, tam_override_reason: draft.reason || null };
    }
    return { assumptions: { targetYear: year }, scenarios: entries, revenueBasis: basis,
      topDown: inputBody('topDownTotal', topDown, year, observed) };
  }
  async function submit(save) {
    if (archived || pending || !lock()) return;
    let address;
    try {
      let payload;
      try { payload = requestBody(); }
      catch (cause) { setError({ message: cause.message }); return; }
      if (save) {
        const { version: saved } = await marketSizingApi.saveVersion(venture.id, payload);
        address = { uid: saved.uid, segment, number: saved.version_number };
        persist(address);
        setVersion(saved);
        setPreview(null);
        history.retry();
        await attach(address);
      } else {
        setPreview(await marketSizingApi.preview(venture.id, payload));
        setVersion(null);
      }
    } catch (cause) {
      setError({ cause, what: address ? 'Study attachment' : save ? 'Version save' : 'Worker preview',
        retry: address ? () => retryAttach(address) : save ? history.retry : () => submit(false) });
    } finally { unlock(); }
  }
  const selectedSegment = data.segments?.find(s => s.uid === segment);
  const editor = (key, draft, change) => <EstimateEditor key={key} field={key} draft={draft} change={change}
    observed={observed} sources={stored.value ?? []} year={year} basis={basis} />;
  function inputCard(key) {
    const conflict = scenario.conflicts?.[key];
    const change = value => put('conflicts', { ...scenario.conflicts, [key]: value });
    return <div key={key} className="grid min-w-0 content-start gap-2">
      {editor(key, scenario[key], v => put(key, v))}
      {conflict && <>
        {editor(key, conflict.other, other => change({ ...conflict, other }))}
        <Field label="Estimate used" value={conflict.used} onChange={used => change({ ...conflict, used })}>
          <option value="">Choose the estimate used</option><option value="0">First estimate</option><option value="1">Second estimate</option></Field>
        <Field label="Reason for this choice" value={conflict.reason} onChange={reason => change({ ...conflict, reason })} />
      </>}
      <button type="button" className={SECONDARY} onClick={() => change(conflict ? null : { other: blank, used: '', reason: '' })}>
        {conflict ? 'Remove second estimate' : 'Compare another estimate'}</button>
    </div>;
  }
  return <div className="grid min-w-0 gap-4 break-words text-sm text-axal-ink dark:text-gray-100">
    <header><p className={MUTED}>Linked venture · {venture.name}</p><h3 className="text-xl font-bold">The sizing sheet</h3>
      {data.study?.product && <p>{data.study.product}</p>}</header>
    <section className={CARD}><h3 className={H2}>Version history</h3>
      <ReadState read={history} what="Sizing history" />
      {history.value?.versions?.length === 0 && <DataState state="not_recorded" reason="This venture has no saved sizing version." />}
      <div className="flex flex-wrap gap-2">{history.value?.versions.map(v =>
        <button key={v.uid} type="button" disabled={busy} className={SECONDARY} onClick={() => openVersion(v.uid)}>
          Open version {v.version_number} · {v.reference_year ?? 'Year not recorded'}
        </button>)}</div>
    </section>
    {pending && <section className={CARD} role="status"><b>Version {pending.number} saved, not attached</b>
      <p>The venture has this version. Retry the study attachment with the saved version ID.</p>
      {!archived && <button type="button" className={SECONDARY} disabled={busy} onClick={() => retryAttach()}>Retry attachment</button>}</section>}
    {attached != null && <p role="status">Version {attached} saved and attached to this study.</p>}
    {error?.cause && <Problem error={error.cause} what={error.what} retry={error.retry} />}
    {error?.message && <p role="alert">{error.message}</p>}
    {version && <Results record={version} />}
    {archived ? <p className={MUTED}>This archived study is read-only. Open a saved version to inspect its figures and sources.</p> :
      <fieldset disabled={busy || Boolean(pending)} className="grid min-w-0 gap-4">
        <legend className="sr-only">New sizing version</legend>
        <section className={CARD}><h3 className={H2}>Scope</h3>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Study segment" value={segment} onChange={v => { clearPreview(); setSegment(v); }}>
              <option value="">Whole study</option>{data.segments?.map(s => <option key={s.uid} value={s.uid}>{s.name}</option>)}
            </Field>
            <Field label="Model reference year" value={year} maxLength={4} onChange={v => { clearPreview(); setYear(v); }} />
            <Field label="Revenue basis" value={basis} onChange={v => { clearPreview(); setBasis(v); }}>
              <option value="annual">Annual</option><option value="cumulative">Cumulative over the horizon</option></Field>
          </div>
          {selectedSegment && <p className={MUTED}>Customer geography · {selectedSegment.customer_countries?.join(', ') || 'Not recorded'}</p>}</section>
        <section className={CARD}><h3 className={H2}>Scenario inputs</h3>
          <label><input type="checkbox" checked={range} onChange={e => { clearPreview(); setRange(e.target.checked); setTab('base'); }} /> Enter low and high scenarios</label>
          {range && <div aria-label="Scenario to edit" className="flex flex-wrap gap-2">{['low', 'base', 'high'].map(k =>
            <button key={k} type="button" aria-pressed={tab === k} className={tab === k ? PRIMARY : SECONDARY} onClick={() => setTab(k)}>{names[k]}</button>)}</div>}
          <h4 className={H2}>{names[tab]} inputs</h4>
          <ReadState read={refs} what="Attached observations" /><ReadState read={stored} what="Venture market sources" />
          {refs.value?.some(r => r.state === 'refused') && <DataState state="refused" what="An attached observation" />}
          {refs.value?.some(r => r.state === 'unreadable') && <DataState state="unavailable" what="An attached observation" onRetry={refs.retry} />}
          {refs.value?.some(r => r.state === 'gone') && <DataState state="not_recorded" reason="An attached observation is no longer available at its source." />}
          {refs.value?.length === 0 && <p>No observation is attached to this study. <Link className="underline" to={studyHref(projectUid, 'evidence')}>Evidence and findings</Link></p>}
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{Object.keys(FIELDS).map(inputCard)}</div>
        </section>
        <section className={CARD}><h3 className={H2}>{names[tab]} override</h3>
          {editor('tamOverride', scenario.tamOverride, v => put('tamOverride', v))}
          <Field label="Override reason" value={scenario.reason} onChange={v => put('reason', v)} /></section>
        <details className={CARD}><summary>Optional top-down check</summary>
          {editor('topDownTotal', topDown, v => { clearPreview(); setTopDown(v); })}</details>
        {preview && <Results record={preview} preview />}
        <div className="flex flex-wrap gap-2"><button className={SECONDARY} type="button" onClick={() => submit(false)}>Preview figures</button>
          <button className={PRIMARY} type="button" disabled={attached != null} onClick={() => submit(true)}>Save version and attach</button></div>
      </fieldset>}
  </div>;
}

/** D10626 part 3 (#10626): the study's market estimates, which need no venture, then its venture's sizing versions. An open estimate has the page. */
export default function SizeAndScenarios(props) {
  const [q] = useSearchParams();
  const estimates = props.data?.study ? <MarketEstimates projectUid={props.projectUid} archived={props.archived} /> : null;
  if (estimates && q.get('estimate')) return estimates;
  return <div className="grid min-w-0 gap-4">{estimates}<VentureSizing {...props} /></div>;
}

function VentureSizing({ projectUid, data, retry, archived }) {
  const venture = ventureCase(data?.venture);
  if (venture.state === 'no_access') return <DataState state="refused" what="The linked venture" />;
  if (venture.state === 'unreadable') return <DataState state="unavailable" what="The linked venture" onRetry={retry} />;
  if (venture.state === 'none') return <section className={CARD}>
    <h3 className={H2}>This study is not linked to a venture</h3>
    <DataState state="not_recorded" reason="Sizing versions belong to a venture. Link the open venture in Scope to build a model." />
    <Link className="underline" to={studyHref(projectUid, 'scope')}>Open Scope</Link>
  </section>;
  return <SizingSheet key={projectUid + ':' + venture.id} projectUid={projectUid} data={data} venture={venture} archived={archived} />;
}
