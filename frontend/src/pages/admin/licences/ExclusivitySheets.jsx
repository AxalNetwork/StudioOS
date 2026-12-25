/** D9825: L68–L70 sheets for the existing territory review and named-region routes. D10092 part 2: the picker's rows say who recorded a region and open Edit and Retire (RGE01, RGE07). */
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Sheet, Unreadable } from '../../../ui';
import { SCOPE_LABELS, STATE_LABELS, yearLine } from './exclusivityModel';
import { ReasonField, WriteBar, badBox, fieldInput, ghostBtn, infoBox, okBox, primaryBtn, reasonOk, useLiveRegion, warnBox } from './PricingImportSheet';
import { tdClass, thClass } from './PricingShell';
import { NOT_RECORDED, KIND_LABELS as kinds, regionDay, regionRecorder, settle } from './regionChangeModel';
import { RegionChangeSheet } from './RegionChangeSheets';
import { LicenceActionUnavailable, LicenceField } from './LicenceLifecycleSheets';

const caption = 'text-xs text-gray-600 dark:text-gray-400';
const reasonMessage = 'Say why, in 3 to 500 characters.';
const codes = (value) => [...new Set(value.toUpperCase().split(/[\s,]+/).filter(Boolean))];

function Actions({ onClose, busy, form, label, disabled }) {
  return <div className="flex flex-wrap justify-end gap-2">
    <button type="button" className={`${ghostBtn} min-h-11`} onClick={onClose} disabled={busy}>Cancel</button>
    <button type="submit" className={`${primaryBtn} min-h-11`} form={form} disabled={busy || disabled}>{busy ? 'Saving…' : label}</button>
  </div>;
}

export function OpenExclusivityReviewSheet({ api, view, onClose, onOpened, onViewReview }) {
  const id = useId();
  const inFlight = useRef(false);
  const [trigger, setTrigger] = useState('hq');
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState(null);
  const [refusal, setRefusal] = useState(null);
  const [busy, setBusy] = useState(false);
  const terms = view.exclusivity;
  const territory = [...terms.territory.countries, ...terms.territory.regions];
  const firstYear = view.progress[0] ? yearLine(view.progress[0], view.operating.currency) : null;
  const reviewRequired = refusal && (refusal.code === 'review_open' || refusal.code === 'nothing_to_review' || refusal.unknown);

  useEffect(() => { if (reasonError) document.getElementById(`${id}-reason`)?.focus(); }, [reasonError, id]);

  async function submit(event) {
    event.preventDefault();
    if (inFlight.current || reviewRequired) return;
    if (!reasonOk(reason)) { setReasonError(reasonMessage); return; }
    inFlight.current = true;
    setReasonError(null);
    setRefusal(null);
    setBusy(true);
    try {
      const response = await api.openReview(view.licence_uid, { trigger, reason: reason.trim() });
      onOpened(response.review);
    } catch (error) {
      if (error?.code === 'reason_required') setReasonError(reasonMessage);
      else {
        const unknown = !error?.status || error.status >= 500;
        setRefusal({ code: error?.code, unknown, text: unknown
          ? 'The review result is unavailable. Read the current reviews before trying again.'
          : `${error.message || 'The Worker refused the review.'} Your reason is kept.` });
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <Sheet label="Open an exclusivity review" title="Open a review of this exclusivity" onClose={() => !inFlight.current && onClose()}
      testId="exclusivity-open-review-sheet" footer={<Actions form={`${id}-form`} label="Open review" busy={busy} onClose={onClose} disabled={!!reviewRequired} />}>
      <form id={`${id}-form`} onSubmit={submit} className="flex flex-col gap-4 px-5 py-4" noValidate>
        <WriteBar what="open an exclusivity review" />
        <div className={infoBox}><p>The review starts here. Changes to the licence require a separate review action.</p>
          <p>{SCOPE_LABELS[terms.scope_type]} · {STATE_LABELS[terms.state]} · version {terms.revision}</p>
          <p>Territory · {territory.length ? territory.join(', ') : 'Not recorded'}</p>
          {firstYear && <p>{firstYear.label} · {firstYear.period} · {firstYear.metrics.map((metric) => metric.text).join(' · ') || firstYear.status}</p>}
        </div>
        {refusal && <div className={badBox} role="alert">
          <p>{refusal.text}</p>
          {reviewRequired && <button type="button" className={`${ghostBtn} min-h-11`} onClick={onViewReview}>{refusal.code === 'review_open' ? 'Go to the open review' : 'Read current reviews'}</button>}
        </div>}
        <fieldset className="m-0 flex flex-col gap-1 border-0 p-0" disabled={busy}>
          <legend className="text-sm font-semibold">How it started</legend>
          <label className="flex min-h-11 items-center gap-2 text-sm"><input type="radio" name={`${id}-trigger`} checked={trigger === 'hq'} onChange={() => setTrigger('hq')} />HQ</label>
          <label className="flex min-h-11 items-center gap-2 text-sm"><input type="radio" name={`${id}-trigger`} checked={trigger === 'review_date'} onChange={() => setTrigger('review_date')} />Review date reached</label>
        </fieldset>
        <ReasonField id={`${id}-reason`} value={reason} onChange={setReason} error={reasonError} disabled={busy} />
      </form>
    </Sheet>
  );
}

function AddRegionSheet({ regions, api, opener, onClose, onUse, readRegions }) {
  const id = useId();
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ kind: 'subnational', name: '', countries: '', id: '', parent_region_id: '', reason: '' });
  const [errors, setErrors] = useState({});
  const [notice, setNotice] = useState(null);
  const set = (field) => (event) => setForm((old) => ({ ...old, [field]: event.target.value }));
  const normalizedCode = form.id.trim().toUpperCase();

  useEffect(() => { const field = Object.keys(errors)[0]; if (field) document.getElementById(`${id}-${field}`)?.focus(); }, [errors, id]);

  async function submit(event) {
    event.preventDefault();
    if (inFlight.current || notice?.unknown) return;
    const body = { ...form, id: normalizedCode, name: form.name.trim(), countries: codes(form.countries),
      parent_region_id: form.parent_region_id || null, reason: form.reason.trim() };
    const fields = {};
    if (!body.name) fields.name = 'Enter a name.';
    if (!body.countries.length || body.countries.some((country) => !/^[A-Z]{2}$/.test(country))) fields.countries = 'Enter ISO two-letter country codes.';
    else if (form.kind !== 'multi_country' && body.countries.length !== 1) fields.countries = 'A subnational region or metro lies in exactly one country.';
    if (!/^[A-Z0-9-]{2,40}$/.test(body.id)) fields.id = 'Use 2 to 40 letters, digits or hyphens.';
    if (!reasonOk(body.reason)) fields.reason = reasonMessage;
    setErrors(fields);
    if (Object.keys(fields).length) return;
    inFlight.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const { region } = await api.addRegion(body);
      if (!region || region.id !== body.id) throw new Error('Region response unavailable');
      onUse(region, true);
    } catch (error) {
      if (error?.code === 'reason_required') setErrors({ reason: reasonMessage });
      else if (error?.code === 'invalid_region' && error.data?.fields) setErrors(error.data.fields);
      else if (error?.code === 'region_exists') {
        setErrors({ id: error.message });
        setNotice({ code: body.id, text: 'A region with that code already exists. Your entries are kept.' });
      } else {
        const unknown = !error?.status || error.status >= 500;
        setNotice({ unknown, text: unknown ? 'The result is unavailable. Check the named regions before trying again.' : error.message });
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function useExisting() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const latest = await readRegions();
      const region = latest.find((item) => item.id === notice.code && !item.retired_at);
      if (region) onUse(region, false);
      else setNotice({ text: 'That code is unavailable for selection. Your entries are kept.' });
    } catch {
      setNotice({ text: 'Named regions could not be read. Your entries are kept.' });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <Sheet label="Add a named region" title="Add a named region" returnFocusTo={opener} onClose={() => !inFlight.current && onClose()} testId="territory-add-region-sheet"
      footer={<Actions form={`${id}-form`} label="Add region" busy={busy} onClose={onClose} disabled={notice?.unknown} />}>
      <form id={`${id}-form`} onSubmit={submit} className="flex flex-col gap-4 px-5 py-4" noValidate>
        <WriteBar what="record a named region" />
        {notice && <div className={badBox} role="alert"><p>{notice.text}</p>
          {notice.code === normalizedCode && <button type="button" className={`${ghostBtn} min-h-11`} onClick={useExisting} disabled={busy}>Use {notice.code} instead</button>}
          {notice.unknown && <button type="button" className={`${ghostBtn} min-h-11`} onClick={() => { readRegions().catch(() => {}); onClose(); }}>Review named regions</button>}
        </div>}
        <fieldset className="m-0 flex flex-wrap gap-3 border-0 p-0" disabled={busy}>
          <legend className="text-sm font-semibold">Kind (required)</legend>
          {Object.entries(kinds).map(([key, label]) => <label key={key} className="flex min-h-11 items-center gap-2 text-sm"><input type="radio" name={`${id}-kind`} value={key} checked={form.kind === key} onChange={set('kind')} />{label}</label>)}
        </fieldset>
        <LicenceField id={`${id}-name`} label="Name (required)" error={errors.name}>
          {(props) => <input {...props} disabled={busy} className={fieldInput} maxLength={120} value={form.name} onChange={set('name')} />}
        </LicenceField>
        <LicenceField id={`${id}-countries`} label="Countries (required)" error={errors.countries} hint="Enter two-letter country codes separated by commas.">
          {(props) => <input {...props} disabled={busy} className={fieldInput} value={form.countries} onChange={set('countries')} />}
        </LicenceField>
        <LicenceField id={`${id}-id`} label="Code (required)" error={errors.id} hint="The code becomes the permanent region identifier.">
          {(props) => <input {...props} disabled={busy} className={fieldInput} maxLength={40} value={form.id} onChange={set('id')} />}
        </LicenceField>
        <LicenceActionUnavailable>Propose a code with Eadwyn</LicenceActionUnavailable>
        <LicenceField id={`${id}-parent_region_id`} label="Parent region (optional)" error={errors.parent_region_id} hint="The parent must contain these countries.">
          {(props) => <select {...props} disabled={busy} className={fieldInput} value={form.parent_region_id} onChange={set('parent_region_id')}>
            <option value="">No parent</option>
            {regions.filter((item) => !item.retired_at).map((item) => <option key={item.id} value={item.id}>{item.name} · {item.id}</option>)}
          </select>}
        </LicenceField>
        <ReasonField id={`${id}-reason`} value={form.reason} onChange={(reason) => setForm((old) => ({ ...old, reason }))} error={errors.reason} disabled={busy} />
      </form>
    </Sheet>
  );
}

/** The Recorded cell: who and which day, each Not recorded on its own when the read has none. */
function Recorded({ region }) {
  const { by } = regionRecorder(region);
  return <>{by === NOT_RECORDED ? <span className="italic">○ {NOT_RECORDED}</span> : by}<span className={`block ${caption}`}>{regionDay(region.created_at) || `○ ${NOT_RECORDED}`}</span></>;
}

function RegionRow({ region, chosen, onToggle, onChange, buttonRef }) {
  const named = `${region.id} ${region.name}`;
  return (
    <tr data-testid={`region-row-${region.id}`} className="align-top">
      <td className={tdClass}><label className="flex min-h-11 min-w-11 cursor-pointer items-center justify-center"><input type="checkbox" aria-label={`Choose ${named}`} checked={chosen} onChange={() => onToggle(region.id)} /></label></td>
      <td className={`${tdClass} whitespace-nowrap font-mono`}>{region.id}</td>
      <th scope="row" className={`${tdClass} text-left font-semibold`}>{region.name}</th>
      <td className={tdClass}>{kinds[region.kind] || NOT_RECORDED}</td>
      <td className={tdClass}>{(region.countries || []).join(' · ') || NOT_RECORDED}</td>
      <td className={tdClass}>{region.parent_region_id || 'No parent'}</td>
      <td className={tdClass}><Recorded region={region} /></td>
      <td className={tdClass}>{region.retired_at
        ? <span className="whitespace-nowrap font-semibold">⊘ Retired {regionDay(region.retired_at)}</span>
        : <span className="flex gap-2">
          <button ref={buttonRef} type="button" className={`${ghostBtn} min-h-11`} aria-label={`Edit… ${named}`} onClick={() => onChange('edit', region)}>Edit…</button>
          <button type="button" className={`${ghostBtn} min-h-11`} aria-label={`Retire… ${named}`} onClick={() => onChange('retire', region)}>Retire…</button>
        </span>}</td>
    </tr>
  );
}

const savedText = (result) => {
  const named = `${result.region.id} ${result.region.name}`;
  if (result.settled === 'unchanged') return `${named} is as you opened it. Your change was not saved.`;
  if (result.settled === 'conflict') return `${named} changed since you opened it and does not hold your change. Check it before trying again.`;
  if (result.settled === 'missing') return `${named} is not in the named regions, so the result of your change is unknown.`;
  if (result.found) return `${named} is recorded with your change.`;
  if (result.action === 'retire') return `${named} is retired. Licences that already name it keep it. It can no longer be chosen.`;
  return `${named} is saved.${result.readBack ? ` Read back from the named regions at ${result.at} UTC.` : ''}`;
};

/** `held`: the regions the recorded exclusivity already names. `onRetired(id)`: a region not among them was retired, so it cannot be chosen. */
export function TerritoryRegionPicker({ api, selected, held = [], opener, onClose, onApply, onRetired }) {
  const [choices, setChoices] = useState(selected);
  const [read, setRead] = useState({ state: 'loading', regions: [] });
  const [kind, setKind] = useState('all');
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const [change, setChange] = useState(null); // { action, region }: the edit or retire sheet
  const [result, setResult] = useState(null);
  const [region, announce] = useLiveRegion('territory-region-live');
  const searchRef = useRef(null);
  const rowRef = useRef(null); // the row a closed sheet returns to
  // One object for the picker's life, read when it opens: a new `initialFocus` makes the sheet take the focus again, mid-search.
  const [landing] = useState(() => ({ get current() { return rowRef.current || searchRef.current; } }));
  const failedRef = useRef(null);
  const [backTo, setBackTo] = useState(null);
  const [doubt, setDoubt] = useState(null); // { region, pending }: a change nobody can say was saved
  const seq = useRef(0);
  const readRegions = useCallback(async () => {
    const attempt = ++seq.current;
    setRead({ state: 'loading', regions: [] });
    try {
      const { regions } = await api.regions();
      if (!Array.isArray(regions)) throw new Error('Named regions unavailable');
      if (attempt === seq.current) setRead({ state: 'ready', regions });
      return regions;
    } catch (error) {
      if (attempt === seq.current) setRead({ state: error?.status === 403 ? 'refused' : 'unavailable', regions: [] });
      throw error;
    }
  }, [api]);
  useEffect(() => {
    readRegions().catch(() => {});
    return () => { seq.current += 1; };
  }, [readRegions]);
  // The announcement waits for the picker to be on screen again: a live region says only what changes in it.
  useEffect(() => { if (result && !change) announce(savedText(result)); }, [result, change, announce]);
  useEffect(() => { if (read.state === 'unavailable') failedRef.current?.querySelector?.('button')?.focus(); }, [read.state]);

  if (adding) return <AddRegionSheet regions={read.regions} api={api} opener={opener} readRegions={readRegions} onClose={() => setAdding(false)} onUse={(added, isNew) => {
    onApply([...new Set([...choices, added.id])], isNew ? added : null);
  }} />;

  const replace = (latest) => {
    if (!latest) return;
    setRead((old) => ({ ...old, regions: old.regions.map((item) => (item.id === latest.id ? latest : item)) }));
    // A retired region the recorded exclusivity already names stays chosen; any other could not be saved.
    if (!latest.retired_at || held.includes(latest.id)) return;
    setChoices((old) => old.filter((id) => id !== latest.id));
    onRetired?.(latest.id);
  };
  // A sheet closed on an unknown result: the fresh read says which it was. If that read fails too, the doubt stays on screen.
  const settleDoubt = async (left) => {
    setDoubt(left);
    const now = settle(left.region, left.pending, await readRegions());
    const latest = now?.region || now?.current;
    replace(latest);
    setDoubt(null);
    setResult({ action: left.pending.action, region: latest || left.region, readBack: false, ...(now?.state === 'recorded' ? { found: true } : { settled: now?.state || 'missing' }) });
  };
  const readAgain = () => {
    setResult(null);
    searchRef.current?.focus(); // the button pressed goes away while the read runs
    (doubt ? settleDoubt(doubt) : readRegions()).catch(() => {});
  };
  if (change) return <RegionChangeSheet key={`${change.action}:${change.region.id}`} api={api} action={change.action} region={change.region} regions={read.regions}
    onRead={(latest) => setRead({ state: 'ready', regions: latest })}
    onClose={(latest, unsettled) => {
      replace(latest);
      setChange(null);
      if (unsettled) (unsettled.unknown ? settleDoubt(unsettled) : readRegions()).catch(() => {});
    }}
    onDone={(done) => {
      replace(done.region);
      setResult(done);
      setChange(null);
    }} />;

  const query = search.trim().toLowerCase();
  const regions = read.regions.filter((item) => (!item.retired_at || choices.includes(item.id)) && (kind === 'all' || item.kind === kind)
    && [item.id, item.name, ...(item.countries || [])].some((value) => String(value ?? '').toLowerCase().includes(query)));
  const toggle = (id) => setChoices((old) => old.includes(id) ? old.filter((code) => code !== id) : [...old, id]);
  const open = (action, item) => { setResult(null); announce(''); setBackTo(item.id); setChange({ action, region: item }); };
  const count = choices.length;
  return (
    <Sheet label="Named regions" title="Named regions" initialFocus={landing} returnFocusTo={opener} onClose={onClose} wide testId="territory-region-picker"
      footer={<div className="flex flex-wrap justify-end gap-2">
        {read.state === 'ready' && <button type="button" className={`${ghostBtn} min-h-11 mr-auto`} onClick={() => setAdding(true)}>Add region…</button>}
        <button type="button" className={`${ghostBtn} min-h-11`} onClick={onClose}>Cancel</button>
        {read.state === 'ready' && <button type="button" className={`${primaryBtn} min-h-11`} onClick={() => onApply(choices)}>{count ? `Use ${count} ${count === 1 ? 'region' : 'regions'}` : 'Use no regions'}</button>}
      </div>}>
      <div className="flex flex-col gap-3 px-5 py-4">
        {region}
        {doubt && <p role="alert" className={warnBox} data-testid="territory-region-doubt"><strong>? Result unknown · </strong>Nobody can say yet whether your change to {doubt.region.id} {doubt.region.name} was saved.</p>}
        {result && <div className={`${result.readBack || result.found ? okBox : warnBox} flex flex-wrap items-center gap-2`} data-testid="territory-region-result">
          <p>{result.settled ? '!' : result.action === 'retire' ? '⊘' : '✓'} {savedText(result)}</p>
          {!result.readBack && !result.found && !result.settled && <><p>The named regions could not be read again, so this shows the write’s own answer.</p>
            <button type="button" className={`${ghostBtn} min-h-11`} onClick={readAgain}>Read named regions again</button></>}
        </div>}
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_12rem]">
          <label className="text-sm font-semibold">Search regions<input ref={searchRef} type="search" className={fieldInput} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Code, name or country" /></label>
          <label className="text-sm font-semibold">Kind<select className={fieldInput} value={kind} onChange={(event) => setKind(event.target.value)}>
            <option value="all">All</option>{Object.entries(kinds).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></label>
        </div>
        {read.state === 'loading' && <p role="status" className={caption}>Reading named regions…</p>}
        {read.state === 'refused' && <p role="status" className={caption}>Access refused. Only a Super Admin can read named regions.</p>}
        {read.state === 'unavailable' && <div ref={failedRef}><Unreadable what="Named regions" claim="This is not an empty list. The regions already on the exclusivity still show." onRetry={readAgain} /></div>}
        {read.state === 'ready' && (regions.length ? <div className="overflow-x-auto rounded-lg border border-gray-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-600 dark:border-gray-800" tabIndex={0} role="region" aria-label="Named regions table">
          <table className="w-full border-collapse text-left text-[12.5px]">
            <caption className="sr-only">Named regions, with who recorded each one and when</caption>
            <thead><tr>{['Choose', 'Code', 'Name', 'Kind', 'Countries', 'Parent', 'Recorded', 'Actions'].map((head) => <th key={head} scope="col" className={thClass}>{head}</th>)}</tr></thead>
            <tbody>{regions.map((item) => <RegionRow key={item.id} region={item} chosen={choices.includes(item.id)} onToggle={toggle} onChange={open} buttonRef={item.id === backTo ? rowRef : undefined} />)}</tbody>
          </table>
        </div> : read.regions.length
          ? <p className={`${caption} flex flex-wrap items-center gap-2`}>No named regions match this search.
            <button type="button" className={`${ghostBtn} min-h-11`} onClick={() => { setSearch(''); setKind('all'); searchRef.current?.focus(); }}>Clear search</button></p>
          : <p className={caption}>No named regions yet. Territories use whole countries until a region is added.</p>)}
        {read.state === 'ready' && <p className={caption}>Each region shows who recorded it and when. Edit changes its name, kind, countries or parent; its code is permanent. Retire stops it being chosen.</p>}
      </div>
    </Sheet>
  );
}
