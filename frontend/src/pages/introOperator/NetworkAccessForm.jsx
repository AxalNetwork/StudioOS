/** D10717 (#10717): the governed-action grant sheet and revoke confirmation from NIE24–NIE25. */
import React, { useEffect, useRef, useState } from 'react';
import { networkAccessApi } from '../../lib/api/networkAccess.js';
import { Sheet } from '../../ui';
import { BTN, BTN_PRIMARY, INPUT, LABEL, Note } from '../introRequests/introKit.jsx';
import { grantFor, GRANT_KINDS, holderName, validReason } from './networkAccessModel.js';

function AdminPicker({ roster, rows, selected, onChange, onRetry }) {
  const [search, setSearch] = useState('');
  const term = search.trim().toLowerCase();
  if (roster.state === 'loading') return <p aria-busy="true">Reading HQ admins…</p>;
  if (roster.state === 'unavailable') return <Note tone="bad" glyph="!">
    <strong>Unavailable</strong><p>The HQ admin list could not be read.</p>
    <button type="button" className={BTN} onClick={onRetry}>Try again</button>
  </Note>;
  const matches = roster.admins.filter((admin) => holderName(admin).toLowerCase().includes(term));
  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className={LABEL}>HQ admin</legend>
      <input className={INPUT} type="search" aria-label="Search HQ admins" placeholder="Search by name" value={search} onChange={(event) => setSearch(event.target.value)} />
      {matches.length ? <div className="max-h-52 overflow-y-auto rounded-lg border border-axal-hairline">
        {matches.map((admin) => (
          <label key={admin.id} className="flex min-h-11 cursor-pointer items-center gap-2 border-b border-axal-hairline p-2 last:border-b-0">
            <input type="radio" name="network-hq-admin" checked={selected === admin.id} onChange={() => onChange(admin.id)} />
            <span className="min-w-0 break-words">
              <strong>{holderName(admin)}</strong>
              {admin.superAdmin && <span className="ml-2 text-xs text-axal-muted">Super Admin</span>}
              {GRANT_KINDS.filter(({ id }) => grantFor(rows ?? [], admin.id, id)).map(({ id }) => (
                <span key={id} className="block text-xs text-axal-muted">{id === 'operator' ? 'Already an operator' : 'Already a reviewer'}</span>
              ))}
            </span>
          </label>
        ))}
      </div> : <p className="text-sm text-axal-muted">{term ? 'No active HQ admin matches this search.' : 'No active HQ admins.'}</p>}
      <p className="text-xs text-axal-muted">Active HQ admins only. An inactive admin cannot be granted.</p>
    </fieldset>
  );
}

export default function NetworkAccessForm({ action, rows, onSave, onReconcile, grantButton, onClose }) {
  const granting = action.type === 'grant';
  const original = action.original;
  const [step, setStep] = useState('scope');
  const [selected, setSelected] = useState(null);
  const [kind, setKind] = useState(original?.kind ?? 'operator');
  const [reason, setReason] = useState('');
  const [roster, setRoster] = useState({ state: 'loading' });
  const [rosterAttempt, setRosterAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(null);
  const saving = useRef(false);
  const errorRef = useRef(null);
  const reviewRef = useRef(null);
  const submitRef = useRef(null);
  const restoreSubmitFocus = useRef(false);
  const user = granting ? roster.admins?.find((admin) => admin.id === selected) : original.user;
  const canSave = !!rows && !!user && validReason(reason) && !busy;
  const held = granting && user && grantFor(rows ?? [], user.id, kind);
  const retryRoster = () => setRosterAttempt((value) => value + 1);

  useEffect(() => {
    if (!granting) return;
    let active = true;
    setRoster({ state: 'loading' });
    networkAccessApi.admins().then((response) => {
      if (!Array.isArray(response?.items)) throw new Error('Invalid HQ admin response');
      const admins = response.items.filter((item) => item.is_active === 1 && item.branch === null).map((item) => ({
        id: item.user_id, name: item.name, superAdmin: item.super_admin === 1,
      }));
      if (active) setRoster({ state: 'ok', admins });
    }).catch(() => { if (active) setRoster({ state: 'unavailable' }); });
    return () => { active = false; };
  }, [granting, rosterAttempt]);

  useEffect(() => { if (failure) errorRef.current?.focus(); }, [failure]);
  useEffect(() => {
    if (!busy && restoreSubmitFocus.current) {
      if (!failure) submitRef.current?.focus();
      restoreSubmitFocus.current = false;
    }
  }, [busy, failure]);
  useEffect(() => { if (step === 'review') reviewRef.current?.focus(); }, [step]);

  const close = () => { if (!saving.current) onClose(); };
  const submit = async (event) => {
    event.preventDefault();
    if (!canSave || saving.current) return;
    if (granting && step === 'scope') {
      setFailure(null);
      setStep('review');
      return;
    }
    saving.current = true;
    restoreSubmitFocus.current = true;
    setBusy(true);
    setFailure(null);
    try {
      const result = await onSave({ type: action.type, kind, user, reason: reason.trim(), original });
      if (result?.code === 'grantee_not_hq_admin') {
        setStep('scope');
        setSelected(null);
        retryRoster();
      }
      setFailure(result);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };

  const reread = async () => {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    try { setFailure(await onReconcile({ type: action.type, kind, user, original })); }
    finally { saving.current = false; setBusy(false); }
  };

  const title = granting ? (step === 'review' ? 'Review the grant' : 'Grant access')
    : `Revoke ${holderName(user)}’s ${kind} access?`;
  const reasonField = (
    <div>
      <label className={LABEL} htmlFor="network-grant-reason">Reason (required)</label>
      <textarea className={`${INPUT} mt-1`} id="network-grant-reason" aria-describedby="network-grant-reason-hint"
        rows={4} maxLength={500} required value={reason} disabled={busy} onChange={(event) => setReason(event.target.value)} />
      <div className="mt-1 flex justify-between gap-2 text-xs text-axal-muted" id="network-grant-reason-hint">
        <span>{granting ? 'Kept on the record with the grant.' : 'Kept in the audit log with the revoke.'}</span>
        <span className="shrink-0 font-mono">{reason.length} / 500</span>
      </div>
    </div>
  );

  return (
    <Sheet title={title} eyebrow={granting ? `Step ${step === 'review' ? '2 of 4 · Review' : '1 of 4 · Scope'}` : 'Step 1 of 3 · Scope and review'}
      onClose={close} returnFocusTo={granting ? grantButton : undefined} width={520} phone="full"
      testId="network-access-sheet" alert={!granting} focusKey={step}>
      <form className="space-y-4" onSubmit={submit} aria-busy={busy || undefined}>
        {granting && <ol aria-label="Grant steps" className="grid grid-cols-4 gap-1 text-xs text-axal-muted">
          {['Scope', 'Review', 'Confirm it’s you', 'Result'].map((label, at) => (
            <li key={label} aria-current={(step === 'scope' ? 0 : 1) === at ? 'step' : undefined}
              className="rounded border border-axal-hairline p-1.5 aria-[current=step]:font-bold aria-[current=step]:text-axal-ink">{label}</li>
          ))}
        </ol>}
        {granting && step === 'scope' && <>
          <AdminPicker roster={roster} rows={rows} selected={selected} onChange={setSelected} onRetry={retryRoster} />
          <fieldset className="space-y-1">
            <legend className={LABEL}>Kind</legend>
            {GRANT_KINDS.map(({ id, label, description }) => (
              <label key={id} className="flex min-h-11 items-center gap-2 rounded-lg border border-axal-hairline px-2">
                <input type="radio" name="network-grant-kind" checked={kind === id} onChange={() => setKind(id)} />
                <span><strong>{label}</strong> <span className="text-xs text-axal-muted">{description}</span></span>
              </label>
            ))}
          </fieldset>
          {reasonField}
        </>}
        {granting && step === 'review' && user && <>
          <p tabIndex={-1} ref={reviewRef}><strong>{holderName(user)}</strong> becomes {kind === 'operator' ? 'an operator' : 'a reviewer'}.</p>
          <div className="rounded-lg border border-axal-hairline p-3"><strong>Reason</strong><p className="whitespace-pre-wrap break-words">{reason.trim()}</p></div>
          <Note>{kind === 'operator' ? 'Operators work introduction requests on the operator desk.' : 'Reviewers decide requester readiness on the reviewer desk.'} One row is written to the admin audit log.</Note>
          <p className="text-sm">Nobody is notified.</p>
        </>}
        {!granting && <>
          {!user.hq_admin && <Note tone="warn" glyph="⊘">{holderName(user)} is not an HQ admin. The desks refuse them already. The audit log keeps the receipt.</Note>}
          <p>{holderName(user)} loses {kind} access now. Cases assigned to them stay assigned. Any other kind of grant stays in force.</p>
          {reasonField}
          <p className="text-sm text-axal-muted">Confirm it’s you when asked. Nobody is notified.</p>
        </>}
        {held && <Note tone="warn" glyph="⊘">Already granted. {holderName(user)} already holds this kind.</Note>}
        {failure && <div ref={errorRef} tabIndex={-1}><Note tone="bad" glyph="!" role="alert">
          {failure.message}
          {failure.uncertain && !rows && <button type="button" className={BTN} disabled={busy} onClick={reread}>Try reading grants again</button>}
        </Note></div>}
        <div className="flex flex-wrap justify-end gap-2">
          {granting && step === 'review'
            ? <button type="button" className={BTN} disabled={busy} onClick={() => { setFailure(null); setStep('scope'); }}>Back</button>
            : <button type="button" className={BTN} disabled={busy} onClick={close}>Cancel</button>}
          <button type="submit" ref={submitRef} className={BTN_PRIMARY} disabled={!canSave || !!held}>
            {busy ? 'Saving…' : failure?.uncertain ? 'Try again' : granting
              ? (step === 'review' ? 'Grant access' : 'Continue to review') : `Revoke ${kind} access`}
          </button>
        </div>
      </form>
    </Sheet>
  );
}
