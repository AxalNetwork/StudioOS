import React, { useId, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import useKeyedRead from '../../../hooks/useKeyedRead.js';
import { EMPTY_REFERENCE, EVIDENCE_FIELDS, fieldError } from './preparationModel.js';
import { dealPreparations, readPrivate } from './preparationReads.js';
import { button, control, heading, link, panel, quiet, ReadState } from './preparationUi.jsx';
import PagedPicker from './PagedPicker.jsx';

function DraftField({ definition, value, onChange, error }) {
  const id = useId();
  const [key, label, kind] = definition;
  const attrs = {
    id, className: control, value: value ?? '', 'aria-invalid': !!error,
    'aria-describedby': error ? id + '-error' : undefined,
    onChange: (event) => onChange(key, event.target.value),
  };
  return (
    <div className={kind === 'long' ? 'sm:col-span-2' : undefined}>
      <label htmlFor={id} className="mb-1 block text-sm font-semibold">{label}</label>
      {typeof kind === 'object' ? (
        <select {...attrs}>
          <option value="">Not recorded</option>
          {Object.entries(kind).map(([option, word]) => <option value={option} key={option}>{word}</option>)}
        </select>
      ) : kind === 'long' ? <textarea {...attrs} rows={4} /> : (
        <input {...attrs} type={kind === 'date' ? 'date' : 'text'} inputMode={['decimal', 'numeric'].includes(kind) ? kind : undefined} />
      )}
      {error && <p id={id + '-error'} className="mt-1 text-sm text-red-700 dark:text-red-300">{fieldError(error)}</p>}
    </div>
  );
}

export function DraftFields({ title, definitions, values, setValue, errors, disabled }) {
  return (
    <section className={panel}>
      <h2 className={heading}>{title}</h2>
      <fieldset disabled={disabled} className="mt-4 grid min-w-0 gap-4 sm:grid-cols-2" aria-label={title}>
        {definitions.map((definition) => <DraftField key={definition[0]} definition={definition} value={values[definition[0]]}
          onChange={setValue} error={errors[definition[0]]} />)}
      </fieldset>
    </section>
  );
}

export function EvidenceSection({ entries, setValue, error, disabled }) {
  const setEntries = (value) => setValue('evidence_refs', value);
  const change = (index, key, value) => setEntries(entries.map((entry, at) => at === index ? { ...entry, [key]: value } : entry));
  return (
    <section className={panel}>
      <h2 className={heading}>Evidence &amp; documents</h2>
      <p className={quiet + ' mt-1'}>References are private to this draft. Document access, grants, and audience delivery are handled separately.</p>
      <fieldset className="mt-4 min-w-0 space-y-3" disabled={disabled} aria-label="Evidence references">
        {entries.length === 0 && <p className={quiet}>No references recorded in this draft.</p>}
        {entries.map((entry, index) => (
          <fieldset key={index} className="grid min-w-0 gap-3 rounded-lg border border-gray-200 p-3 sm:grid-cols-2 dark:border-gray-800">
            <legend className="px-1 text-sm font-semibold">Reference {index + 1}</legend>
            <label className="text-sm font-semibold">Field
              <select className={control + ' mt-1'} value={entry.field ?? ''} onChange={(e) => change(index, 'field', e.target.value)}>
                <option value="">Whole draft</option>
                {EVIDENCE_FIELDS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
            </label>
            <label className="text-sm font-semibold">Kind
              <select className={control + ' mt-1'} value={entry.kind} onChange={(e) => change(index, 'kind', e.target.value)}>
                <option value="typed">Typed</option>
                <option value="quoted">Quoted</option>
              </select>
            </label>
            <label className="text-sm font-semibold">Source
              <input className={control + ' mt-1'} value={entry.source ?? ''} onChange={(e) => change(index, 'source', e.target.value)} />
            </label>
            <label className="text-sm font-semibold">Source link
              <input className={control + ' mt-1'} value={entry.url ?? ''} onChange={(e) => change(index, 'url', e.target.value)} />
            </label>
            <button type="button" className={button + ' justify-self-start'} onClick={() => setEntries(entries.filter((_, at) => at !== index))}>Remove reference {index + 1}</button>
          </fieldset>
        ))}
        {error && <p className="text-sm text-red-700 dark:text-red-300" role="alert">{fieldError(error)}</p>}
        <button type="button" className={button} disabled={entries.length >= 50} onClick={() => setEntries([...entries, { ...EMPTY_REFERENCE }])}>Add reference</button>
      </fieldset>
      <div className="mt-4 flex flex-wrap gap-4">
        <Link to="/admin/contracts" className={link}>Open Contracts</Link>
      </div>
    </section>
  );
}

export function HistorySection({ uid }) {
  const [params] = useSearchParams();
  const before = Number(params.get('before')) || undefined;
  const history = useKeyedRead(JSON.stringify([uid, before]), () => readPrivate(async () => {
    const value = await dealPreparations.revisions(uid, { before, limit: 25 });
    if (!Array.isArray(value?.items)) throw new Error('Invalid revision history');
    return value;
  }));
  const page = history.data?.kind === 'ready' && !history.refreshError ? history.data.value : null;
  const pageHref = (revision) => {
    const search = new URLSearchParams(params);
    if (revision) search.set('before', String(revision));
    else search.delete('before');
    return { search: search.toString() };
  };
  return (
    <section className={panel}>
      <h2 className={heading}>History</h2>
      <ReadState name="revision history" read={history} />
      {page?.items.length === 0 && <p className={quiet}>No revisions on this page.</p>}
      {page && <ol className="divide-y divide-gray-200 dark:divide-gray-800">
        {page.items.map((revision) => (
          <li key={revision.uid} className="py-3">
            <p className="font-semibold">Revision {revision.revision_no}{revision.working ? ' · Working' : ''}{revision.released ? ' · Released' : ''}
              {revision.submitted ? ' · Submitted' : ''}{revision.approved ? ' · Approved' : ''}</p>
            <p className={quiet}>{revision.created_at || 'Date unavailable'} · Admin #{revision.created_by_user_id}</p>
          </li>
        ))}
      </ol>}
      {page && <div className="mt-3 flex gap-4">
        {before && <Link className={link} to={pageHref(null)}>Newest revisions</Link>}
        {page.next_before && <Link className={link} to={pageHref(page.next_before)}>Older revisions</Link>}
      </div>}
    </section>
  );
}

const UNAVAILABLE = {
  audience: ['Audience', 'Audience selection and delivery will be available when reviewed release is supported.'],
  review: ['Review & publish', 'Private revisions can be saved here. Submitting for review and publishing are unavailable.'],
  preview: ['Investor preview', 'The server does not yet serve a preview for this private revision.'],
};

export function DeferredSection({ section }) {
  const [title, reason] = UNAVAILABLE[section];
  return (
    <section className={panel}>
      <h2 className={heading}>{title}</h2>
      <p className={quiet + ' mt-2'}>{reason}</p>
      {section === 'review' && <Link className={link + ' mt-3 inline-block'} to="/admin/approvals">Open Approvals</Link>}
    </section>
  );
}

const loadLeads = (options) => dealPreparations.pickLeads(options);

/**
 * D5456 part 3 — Parties & authority: the pinned issuer (read-only here) and the proposed lead, chosen from the
 * server-paged lead picker. A lead who can no longer lead (deactivated, or no longer an admin or partner) is shown as
 * such and kept until someone chooses again; nothing is cleared silently.
 */
export function PartiesSection({ issuer, lead, leadId, setValue, error, disabled }) {
  const [picked, setPicked] = useState(null);
  const chosen = Number.isSafeInteger(leadId) ? leadId : null;
  const saved = lead && lead.id === chosen ? lead : picked && picked.id === chosen ? { ...picked, eligible: true } : null;
  return (
    <section className={panel} data-testid="preparation-parties">
      <h2 className={heading}>Parties & authority</h2>
      <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
        <div><dt className={quiet}>Issuer · legal party</dt><dd className="font-semibold">{issuer.company_name || `Company #${issuer.company_id}`}</dd></div>
        <div><dt className={quiet}>Proposed lead</dt><dd className="font-semibold" data-testid="preparation-lead">
          {chosen == null ? 'No lead recorded' : saved ? `${saved.name || `User #${saved.id}`}${saved.eligible ? '' : ' · can no longer lead'}` : `User #${chosen}`}
        </dd></div>
      </dl>
      {error && <p className="mt-2 text-sm font-semibold text-red-800 dark:text-red-300" role="alert">{fieldError(error)}</p>}
      <div className="mt-4">
        <PagedPicker label="Choose the lead" noun="admins and partners" name="leads" load={loadLeads} selectedId={chosen}
          disabled={disabled} describe={(person) => person.name || `User #${person.id}`} onSelect={(person) => { setPicked(person); setValue('lead_partner_id', person.id); }} />
        {chosen != null && <button type="button" className={button + ' mt-3'} disabled={disabled} onClick={() => setValue('lead_partner_id', null)}>Clear the lead</button>}
      </div>
      <p className={quiet + ' mt-3'}>Party mandates and signatures are recorded in their own workspaces.</p>
    </section>
  );
}
