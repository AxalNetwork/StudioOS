/**
 * D10654 part 3 (#10654): the form behind "+ New comparison", "Revise scope" and "Fix inputs", and with `only` the
 * two short dialogs: the buyer's retained steps (QV-03) and the second-purchase criterion. Every save is a new version;
 * nothing here edits one. What was typed stays in place when a save fails.
 */
import React, { useMemo, useState } from 'react';
import { CURRENCY_CODES } from '../../../lib/money.js';
import { OfferField, offerButtonClass, offerGhostButtonClass, offerInputClass } from '../kit';
import { writeFailureText } from './useGuardedWrite';
import { blankDraft, blankNarrow, blankStep, bodyFrom, CASH_INPUTS, COST_LINES, draftFrom, HOUR_INPUTS, refusalText, requestIds, withCurrency } from './qualifyModel';
import { MUTED } from './qualifyParts';

const GROUP = 'min-w-0 space-y-3 rounded-lg border border-axal-hairline p-3 dark:border-gray-700';
const LEGEND = 'px-1 text-[13px] font-bold text-axal-ink dark:text-gray-100';

/** Writes one value at a path, copying each level on the way. */
function put(o, [k, ...rest], v) {
  const copy = Array.isArray(o) ? [...o] : { ...o };
  copy[k] = rest.length ? put(o[k], rest, v) : v;
  return copy;
}

export default function ComparisonForm({ view = null, only = null, api, onSaved, onCancel }) {
  const [draft, setDraft] = useState(() => (view ? draftFrom(view) : blankDraft()));
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(null);
  const [idFor] = useState(() => requestIds());
  const { body, errors } = useMemo(() => bodyFrom(draft), [draft]);
  const shown = tried ? errors : {};
  const next = view ? view.latest_version + 1 : 1;
  const set = (path) => (e) => { const v = e.target.value; setDraft((d) => put(d, path, v)); };
  const input = (path, props) => <input className={offerInputClass} value={path.reduce((o, k) => o[k], draft)} onChange={set(path)} {...props} />;

  async function save(e) {
    e.preventDefault();
    setTried(true);
    if (busy || Object.keys(errors).length) return;
    setBusy(true);
    setFailed(null);
    try {
      const { service_name, buyer_name, ...version } = body;
      onSaved(view ? await api.saveVersion(view.uid, { ...version, expected_version: view.latest_version }) : await api.create({ ...body, request_id: idFor(body) }));
    } catch (err) {
      setFailed(refusalText(err) || writeFailureText(err));
      setBusy(false);
    }
  }

  const sourced = (path) => (
    <div className="grid gap-3 sm:grid-cols-2">
      <OfferField label="Source">{input([...path, 'source'], { maxLength: 300, placeholder: 'Interview, quote, invoice' })}</OfferField>
      <OfferField label="Date">{input([...path, 'date'], { type: 'date' })}</OfferField>
    </div>
  );
  const cash = (path, key, label) => (
    <fieldset key={key} className={GROUP}>
      <legend className={LEGEND}>{label}</legend>
      <div className="grid gap-3 sm:grid-cols-2">
        <OfferField label="Amount" hint="Enter 0 if there truly is none. A blank is not zero." error={shown[key]}>{input([...path, 'amount'], { inputMode: 'decimal' })}</OfferField>
        <OfferField label="Currency"><Currency value={path.reduce((o, k) => o[k], draft).currency} onChange={set([...path, 'currency'])} /></OfferField>
      </div>
      {sourced(path)}
    </fieldset>
  );
  const steps = (path, key) => {
    const list = path.reduce((o, k) => o[k], draft);
    return (
      <div className="space-y-3">
        <p className={MUTED}>List what the buyer’s team still does on each case, such as reading and signing off. If there is nothing, add one step of 0 hours.</p>
        {list.map((r, n) => (
          <fieldset key={n} className={GROUP} data-testid="qualify-step">
            <legend className={LEGEND}>Step {n + 1}</legend>
            <div className="grid gap-3 sm:grid-cols-3">
              <OfferField label="Step" error={shown[`${key}.${n}`]}>{input([...path, n, 'step'], { maxLength: 200 })}</OfferField>
              <OfferField label="Who" optional>{input([...path, n, 'who'], { maxLength: 200 })}</OfferField>
              <OfferField label="Hours per case" error={shown[`${key}.${n}.hours`]}>{input([...path, n, 'hours'], { inputMode: 'decimal' })}</OfferField>
            </div>
            {sourced([...path, n])}
            {list.length > 1 && <button type="button" className={offerGhostButtonClass} onClick={() => setDraft((d) => put(d, path, list.filter((_, i) => i !== n)))}>Remove step {n + 1}</button>}
          </fieldset>
        ))}
        {list.length < 30 && <button type="button" className={offerGhostButtonClass} onClick={() => setDraft((d) => put(d, path, [...list, blankStep()]))}>+ Add a step</button>}
      </div>
    );
  };
  const hoursGroup = (path, key, label) => (
    <fieldset key={key} className={GROUP}>
      <legend className={LEGEND}>{label}</legend>
      <OfferField label="Hours" error={shown[key]}>{input([...path, 'hours'], { inputMode: 'decimal' })}</OfferField>
      {sourced(path)}
    </fieldset>
  );
  const scope = (path, key) => (
    <>
      {HOUR_INPUTS.map(([f, label]) => hoursGroup([...path, f], `${key}.${f}`, label))}
      <h3 className="text-[13px] font-extrabold">Review the buyer keeps</h3>
      {steps([...path, 'retained'], `${key}.retained`)}
      {CASH_INPUTS.map(([f, label]) => cash([...path, f], `${key}.${f}`, label))}
    </>
  );
  const costs = (path, key) => COST_LINES.map(([f, label]) => cash([...path, f], `${key}.${f}`, label));
  const second = (
    <>
      <OfferField label="What would justify a second purchase" optional error={shown['second.criterion']}>
        <textarea className={offerInputClass} rows={3} maxLength={500} value={draft.second.criterion} onChange={set(['second', 'criterion'])} />
      </OfferField>
      <div className="grid gap-3 sm:grid-cols-2">
        <OfferField label="Hours released per case, at least" optional error={shown['second.hours_per_case']}>{input(['second', 'hours_per_case'], { inputMode: 'decimal' })}</OfferField>
        <OfferField label="Measured across this many cases" optional error={shown['second.cases']}>{input(['second', 'cases'], { inputMode: 'numeric' })}</OfferField>
      </div>
    </>
  );

  return (
    <form onSubmit={save} className="space-y-5" noValidate data-testid="qualify-form">
      {view && <p className={MUTED}>This saves v{next}. v{view.latest_version} and its dates stay as they are, and nothing decided on it carries over.</p>}
      {only === 'retained' && steps(['scope', 'retained'], 'scope.retained')}
      {only === 'second' && second}
      {!only && (
        <>
          {!view && (
            <div className="grid gap-3 sm:grid-cols-2">
              <OfferField label="Service" error={shown.service_name}>{input(['service_name'], { maxLength: 200 })}</OfferField>
              <OfferField label="Buyer" error={shown.buyer_name}>{input(['buyer_name'], { maxLength: 200 })}</OfferField>
            </div>
          )}
          <OfferField label="Currency of this comparison" hint={`Every amount must be in it. StudioOS doesn’t convert currencies.${view && draft.currency !== view.currency ? ` The amounts saved in ${view.currency} now read as ${draft.currency}, with the same numbers, sources and dates. Check each one before you save.` : ''}`}>
            <Currency value={draft.currency} onChange={(e) => { const v = e.target.value; setDraft((d) => withCurrency(d, v)); }} />
          </OfferField>
          <fieldset className={GROUP}>
            <legend className={LEGEND}>Comparable cases</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <OfferField label="Cases (N)" hint="Cases like this the buyer expects. Setup and one-time cash are spread over them." error={shown.case_count}>{input(['case_count', 'cases'], { inputMode: 'numeric' })}</OfferField>
              <OfferField label="Over what period" optional>{input(['case_count', 'window'], { maxLength: 200, placeholder: '12 months' })}</OfferField>
            </div>
            {sourced(['case_count'])}
          </fieldset>
          {cash(['hourly_value'], 'hourly_value', 'Hourly value of buyer time')}
          {scope(['scope'], 'scope')}
          <h3 className="text-[15px] font-extrabold">Your full cost per case</h3>
          <p className={MUTED}>Private to your firm. None of it appears in the buyer preview.</p>
          {costs(['costs'], 'costs')}
          <label className="flex min-h-[44px] items-center gap-2 text-[13px] font-semibold">
            <input type="checkbox" checked={!!draft.narrow} onChange={(e) => { const on = e.target.checked; setDraft((d) => ({ ...d, narrow: on ? blankNarrow(d.currency) : null })); }} />
            Add a smaller scope, compared only if the full one does not work
          </label>
          {draft.narrow && (
            <div className="space-y-4 border-l-2 border-amber-600 pl-3" data-testid="qualify-narrow">
              <OfferField label="Name of the smaller scope" error={shown['narrow.label']}>{input(['narrow', 'label'], { maxLength: 200 })}</OfferField>
              {scope(['narrow', 'scope'], 'narrow.scope')}
              <h3 className="text-[13px] font-extrabold">Your full cost per case, smaller scope</h3>
              {costs(['narrow', 'costs'], 'narrow.costs')}
            </div>
          )}
          {second}
        </>
      )}
      {tried && Object.keys(errors).length > 0 && <p role="alert" className="text-[13px] font-semibold text-red-700 dark:text-red-300">✕ {Object.keys(errors).length === 1 ? 'One field needs' : `${Object.keys(errors).length} fields need`} another look before this can be saved.</p>}
      {failed && <p role="alert" className="text-[13px] font-semibold text-red-700 dark:text-red-300" data-testid="qualify-not-saved">✕ Not saved. {failed} Everything you typed is still here.</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={offerButtonClass} aria-disabled={busy || undefined}>{busy ? 'Saving…' : failed ? 'Retry save' : view ? `Save as v${next}` : 'Save and compare'}</button>
        <button type="button" className={offerGhostButtonClass} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function Currency(props) {
  return <select className={offerInputClass} {...props}>{CURRENCY_CODES.map((c) => <option key={c} value={c}>{c}</option>)}</select>;
}
