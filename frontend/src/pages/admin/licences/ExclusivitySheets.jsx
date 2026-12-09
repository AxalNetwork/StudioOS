/** D9825: L68–L70 sheets for the existing territory review and named-region routes. */
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Sheet, Unreadable } from '../../../ui';
import { SCOPE_LABELS, STATE_LABELS, yearLine } from './exclusivityModel';
import { ReasonField, WriteBar, badBox, fieldInput, ghostBtn, infoBox, primaryBtn, reasonOk } from './PricingImportSheet';
import { LicenceActionUnavailable, LicenceField } from './LicenceLifecycleSheets';

const caption = 'text-xs text-gray-600 dark:text-gray-400';
const reasonMessage = 'Say why, in 3 to 500 characters.';
const kinds = { subnational: 'Subnational', metro: 'Metro', multi_country: 'Multi-country' };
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
        <LicenceField id={`${id}-parent`} label="Parent region (optional)" hint="The parent must contain these countries.">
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

export function TerritoryRegionPicker({ api, selected, opener, onClose, onApply }) {
  const [choices, setChoices] = useState(selected);
  const [read, setRead] = useState({ state: 'loading', regions: [] });
  const [kind, setKind] = useState('all');
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const searchRef = useRef(null);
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

  if (adding) return <AddRegionSheet regions={read.regions} api={api} opener={opener} readRegions={readRegions} onClose={() => setAdding(false)} onUse={(region, added) => {
    onApply([...new Set([...choices, region.id])], added ? region : null);
  }} />;

  const query = search.trim().toLowerCase();
  const regions = read.regions.filter((region) => (!region.retired_at || choices.includes(region.id)) && (kind === 'all' || region.kind === kind)
    && [region.id, region.name, ...(region.countries || [])].some((value) => value.toLowerCase().includes(query)));
  const toggle = (id) => setChoices((old) => old.includes(id) ? old.filter((code) => code !== id) : [...old, id]);
  const count = choices.length;
  return (
    <Sheet label="Named regions" title="Named regions" initialFocus={searchRef} returnFocusTo={opener} onClose={onClose} width={640} testId="territory-region-picker"
      footer={<div className="flex flex-wrap justify-end gap-2">
        {read.state === 'ready' && <button type="button" className={`${ghostBtn} min-h-11 mr-auto`} onClick={() => setAdding(true)}>Add region…</button>}
        <button type="button" className={`${ghostBtn} min-h-11`} onClick={onClose}>Cancel</button>
        {read.state === 'ready' && <button type="button" className={`${primaryBtn} min-h-11`} onClick={() => onApply(choices)}>{count ? `Use ${count} ${count === 1 ? 'region' : 'regions'}` : 'Use no regions'}</button>}
      </div>}>
      <div className="flex flex-col gap-3 px-5 py-4">
        <label className="text-sm font-semibold">Search regions<input ref={searchRef} type="search" className={fieldInput} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Code, name or country" /></label>
        <label className="text-sm font-semibold">Kind<select className={fieldInput} value={kind} onChange={(event) => setKind(event.target.value)}>
          <option value="all">All</option>{Object.entries(kinds).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        {read.state === 'loading' && <p role="status" className={caption}>Reading named regions…</p>}
        {read.state === 'refused' && <p role="status" className={caption}>Access refused. Only a Super Admin can read named regions.</p>}
        {read.state === 'unavailable' && <Unreadable what="Named regions" onRetry={() => readRegions().catch(() => {})} />}
        {read.state === 'ready' && (regions.length ? <ul className="m-0 list-none space-y-1 p-0" aria-label="Named regions">
          {regions.map((region) => <li key={region.id} className="rounded-md border border-gray-200 dark:border-gray-800">
            <label className="flex min-h-11 items-center gap-3 p-2 text-sm">
              <input type="checkbox" checked={choices.includes(region.id)} onChange={() => toggle(region.id)} />
              <span><strong>{region.name}</strong> · {region.id}<span className={`block ${caption}`}>{kinds[region.kind]} · {region.countries.join(', ')}{region.parent_region_id ? ` · parent ${region.parent_region_id}` : ''}{region.retired_at ? ' · retired' : ''}</span></span>
            </label>
          </li>)}
        </ul> : <p className={caption}>{read.regions.length ? 'No named regions match this search.' : 'No named regions yet. Territories use whole countries until a region is added.'}</p>)}
        {read.state === 'ready' && <p className={caption}>Editing, retiring and recorder details are unavailable here.</p>}
      </div>
    </Sheet>
  );
}
