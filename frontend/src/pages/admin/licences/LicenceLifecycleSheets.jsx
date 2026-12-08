/** D9825: L63–L65 user-licence status and renewal sheets over the D5058 routes. */
import React, { useEffect, useId, useRef, useState } from 'react';
import { Sheet } from '../../../ui';
import { userLicencesApi } from '../../../lib/api/userLicences';
import { dateWord, statusWord } from '../licenceRegistryModel';
import { ReasonField, badBox, fieldInput, ghostBtn, infoBox, primaryBtn, reasonOk } from './PricingImportSheet';
import { STATUS_ACTIONS, availableActions, newTermForm, renewalBody } from './userLicenceLifecycleModel';

const dangerBtn = 'min-h-11 rounded-md bg-rose-700 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-800 disabled:opacity-50 dark:bg-rose-800 dark:hover:bg-rose-900';
const caption = 'text-xs leading-relaxed text-gray-600 dark:text-gray-400';
const reasonMessage = 'Say why, in 3 to 500 characters.';
const day = (value) => dateWord(value) || 'Not recorded';

export function LicenceActionUnavailable({ children }) {
  return <span className={caption} title="This Eadwyn action requires its quote and proposal service.">◇ {children} · unavailable</span>;
}

export function LicenceField({ id, label, error, hint, children }) {
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-semibold">{label}</label>
      {children({ id, 'aria-invalid': error ? true : undefined, 'aria-describedby': error || hint ? `${id}-message` : undefined })}
      {(error || hint) && <p id={`${id}-message`} className={error ? 'mt-1 text-xs font-semibold text-rose-700 dark:text-rose-300' : `mt-1 ${caption}`}>{error || hint}</p>}
    </div>
  );
}

function EarlierTerms({ terms }) {
  if (!terms.length) return <p className={caption}>No earlier term is recorded.</p>;
  return (
    <section aria-label="Earlier terms" className="flex flex-col gap-2">
      <h3 className="font-semibold">Earlier terms</h3>
      <ul className="m-0 list-none space-y-1 p-0 text-sm">
        {terms.map((term) => <li key={term.uid}>Term {term.term_no} · {day(term.starts_on)} to {day(term.ends_on)} · {term.agreement_version || 'Agreement version not recorded'}</li>)}
      </ul>
    </section>
  );
}

function RenewalFields({ prefix, form, setForm, errors, disabled, terms }) {
  const update = (key) => (event) => setForm((old) => ({ ...old, [key]: event.target.value }));
  const setPair = (i, key, value) => setForm((old) => ({
    ...old, pairs: old.pairs.map((pair, pos) => pos === i ? { ...pair, [key]: value } : pair),
  }));
  const pairId = useRef(0);
  const latest = terms.at(-1);
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <LicenceField id={`${prefix}-starts_on`} label="Next term start (required)" error={errors.starts_on} hint={latest ? `Must be after the current term began on ${day(latest.starts_on)}.` : undefined}>
          {(props) => <input {...props} className={fieldInput} type="date" value={form.starts_on} onChange={update('starts_on')} disabled={disabled} />}
        </LicenceField>
        <LicenceField id={`${prefix}-ends_on`} label="Ends (optional)" error={errors.ends_on} hint="Leave empty for a term without an end date.">
          {(props) => <input {...props} className={fieldInput} type="date" value={form.ends_on} onChange={update('ends_on')} disabled={disabled} />}
        </LicenceField>
      </div>
      <LicenceField id={`${prefix}-agreement_version`} label="Agreement version (optional)" error={errors.agreement_version}>
        {(props) => <input {...props} className={fieldInput} value={form.agreement_version} maxLength={120} onChange={update('agreement_version')} disabled={disabled} />}
      </LicenceField>
      <fieldset className="m-0 space-y-2 border-0 p-0" disabled={disabled}>
        <legend className="text-sm font-semibold">Renewal terms (optional)</legend>
        {form.pairs.map((pair, i) => (
          <div key={pair.id} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-2">
            <label className="text-xs">Label<input id={i === 0 ? `${prefix}-renewal_terms` : undefined} className={fieldInput} value={pair.name} onChange={(e) => setPair(i, 'name', e.target.value)} aria-describedby={errors.renewal_terms ? `${prefix}-terms-error` : undefined} /></label>
            <label className="text-xs">Value<input className={fieldInput} value={pair.value} onChange={(e) => setPair(i, 'value', e.target.value)} /></label>
            <button type="button" className={`${ghostBtn} min-h-11`} aria-label={`Remove term ${i + 1}`} onClick={() => setForm((old) => ({ ...old, pairs: old.pairs.filter((item) => item.id !== pair.id) }))}>×</button>
          </div>
        ))}
        {errors.renewal_terms && <p id={`${prefix}-terms-error`} className="text-xs text-rose-700 dark:text-rose-300">{errors.renewal_terms}</p>}
        <button type="button" className={`${ghostBtn} min-h-11`} onClick={() => {
          const id = ++pairId.current;
          setForm((old) => ({ ...old, pairs: [...old.pairs, { id, name: '', value: '' }] }));
        }}>Add a label and value</button>
      </fieldset>
    </>
  );
}

export default function LicenceLifecycleSheet({ action, initial, licenceType, onClose, onSaved, onReadLatest, api = userLicencesApi }) {
  const prefix = useId();
  const titleFocus = useRef(null);
  const inFlight = useRef(false);
  const [view, setView] = useState(initial);
  const [reason, setReason] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [form, setForm] = useState(newTermForm);
  const [errors, setErrors] = useState({});
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);
  const record = view.licence;
  const renew = action === 'renew';
  const end = action === 'terminate';
  const transition = STATUS_ACTIONS[action];
  const allowed = availableActions(view).includes(action);
  const blocked = notice?.reviewLatest;
  const number = (record.terms.at(-1)?.term_no ?? 0) + 1;
  const label = renew ? `Record term ${number}` : end ? 'End licence' : transition.label;
  const title = renew ? `Renew the ${licenceType} licence · record term ${number}` : `${transition.label} the ${licenceType} licence`;

  useEffect(() => {
    const first = Object.keys(errors)[0];
    if (first) document.getElementById(first === 'reason' ? `${prefix}-reason` : `${prefix}-${first}`)?.focus();
  }, [errors, prefix]);

  async function readLatest() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const latest = await onReadLatest();
      setView(latest);
      setConfirmed(false);
      setNotice(null);
    } catch (error) {
      setNotice({ text: error?.status === 403 ? 'Reading the latest licence was refused.' : 'The latest licence is unavailable. Try reading it again.', reviewLatest: true });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function save(event) {
    event.preventDefault();
    if (inFlight.current || blocked || !allowed || (end && !confirmed)) return;
    const prepared = renew ? renewalBody(form, record.revision, reason.trim()) : {
      errors: {}, body: { action, expected_revision: record.revision, reason: reason.trim() },
    };
    if (!reasonOk(reason)) prepared.errors.reason = reasonMessage;
    setErrors(prepared.errors);
    if (Object.keys(prepared.errors).length) return;
    inFlight.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const reply = await (renew ? api.renew(record.uid, prepared.body) : api.status(record.uid, prepared.body));
      onSaved(reply, action);
    } catch (error) {
      const code = error?.code;
      if (code === 'reason_required') setErrors({ reason: reasonMessage });
      else if (code === 'invalid_renewal') setErrors(error.data?.fields || {});
      else if (code === 'renewal_overlaps') setErrors({ starts_on: error.message });
      else if (code === 'licence_changed' || code === 'invalid_transition') {
        const current = error.data?.current;
        setNotice({ text: error.message, current, reviewLatest: true });
      } else if (error?.status >= 400 && error.status < 500) {
        setNotice({ text: error.message || 'The Worker refused the change. Your entries are kept.' });
      } else {
        setNotice({ text: 'The result is unavailable. Your entries are kept. Read the latest licence before trying again.', reviewLatest: true });
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <Sheet label={title} title={<span tabIndex={-1} ref={titleFocus} onKeyDown={(e) => {
      if (e.key === 'Tab' && !e.shiftKey && !notice) {
        e.preventDefault();
        document.getElementById(renew ? `${prefix}-starts_on` : `${prefix}-reason`)?.focus();
      }
    }}>{title}</span>} initialFocus={titleFocus} onClose={() => !inFlight.current && onClose()} testId="user-licence-lifecycle-sheet"
      footer={<div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={`${ghostBtn} min-h-11`} onClick={onClose} disabled={busy}>Cancel</button>
        <button form={`${prefix}-form`} type="submit" className={end ? dangerBtn : `${primaryBtn} min-h-11`} disabled={busy || blocked || !allowed || (end && !confirmed)}>{busy ? 'Working…' : label}</button>
      </div>}>
      <form id={`${prefix}-form`} className="flex flex-col gap-4 px-5 py-4" onSubmit={save} noValidate>
        {notice && <div className={badBox} role="alert">
          <p>{notice.text}</p>
          {notice.current && <p>Now {statusWord(notice.current.status)} · revision {notice.current.revision}. You read revision {record.revision}.</p>}
          {blocked && <button type="button" className={`${ghostBtn} min-h-11`} onClick={readLatest} disabled={busy}>Review the latest</button>}
        </div>}
        {!allowed && <p className={badBox} role="alert">This action is unavailable while the licence is {statusWord(record.status)}. Close the sheet to choose another action.</p>}
        {renew ? <RenewalFields prefix={prefix} form={form} setForm={setForm} errors={errors} disabled={busy} terms={record.terms} /> : (
          <div className={infoBox}>
            <p><strong>What changes</strong> · {statusWord(record.status)} → {statusWord(transition.to)} · {record.licence_ref}</p>
            <p>{transition.effect}</p>
            <p>The account role and its other licences stay the same.</p>
          </div>
        )}
        <ReasonField id={`${prefix}-reason`} value={reason} onChange={setReason} error={errors.reason} disabled={busy} />
        {end && <label className="flex min-h-11 items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} disabled={busy} />I confirm that ending this licence is final.</label>}
        {!renew && <LicenceActionUnavailable>Draft the reason with Eadwyn</LicenceActionUnavailable>}
        {renew && <>
          <div className={infoBox}>
            <p><strong>What changes</strong></p>
            <p>Recording this term makes the licence Active immediately, even if the new term starts later. The licence’s end and renewal dates both become {form.ends_on ? day(form.ends_on) : 'Not recorded if the term has no end date'}.</p>
            <p>Earlier terms stay as signed.</p>
          </div>
          <EarlierTerms terms={record.terms} />
        </>}
        <p className={caption}>Revision you are changing · {record.revision}</p>
      </form>
    </Sheet>
  );
}
