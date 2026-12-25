/**
 * D10654 part 3 (#10654): the two forms behind the commercial record: which live engagement is the signed pilot or a
 * repeat purchase, and how many cases were delivered and measured. Neither records a payment: cash is read from the
 * engagement's own invoice.
 */
import React, { useEffect, useState } from 'react';
import { api as mainApi } from '../../../lib/api.js';
import { Unreadable } from '../../../ui/Honesty';
import { OfferField, offerButtonClass, offerGhostButtonClass, offerInputClass } from '../kit';
import { writeFailureText, zoneReadError } from './useGuardedWrite';
import { refusalText } from './qualifyModel';
import { MUTED } from './qualifyParts';

/** One write at a time, with the sentence a failure leaves behind. */
export function useSend(onDone) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(null);
  const send = async (write) => {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    try { onDone(await write()); } catch (e) { setFailed({ text: refusalText(e) || writeFailureText(e), code: e?.data?.error || e?.code }); }
    setBusy(false);
  };
  return { busy, failed, send };
}

export const NotSaved = ({ failed }) => failed && <p role="alert" className="text-[13px] font-semibold text-red-700 dark:text-red-300" data-testid="qualify-not-saved">✕ Not saved. {failed.text} Your entries are kept.</p>;

function Buttons({ busy, failed, label, onCancel }) {
  return (
    <div className="flex flex-wrap gap-2">
      <button type="submit" className={offerButtonClass} aria-disabled={busy || undefined}>{busy ? 'Saving…' : failed ? 'Retry save' : label}</button>
      <button type="button" className={offerGhostButtonClass} onClick={onCancel}>Cancel</button>
    </div>
  );
}

export function LinkSaleForm({ api, uid, version, kind, onDone, onCancel, readBoard = mainApi.getPartnerDeliveryBoard }) {
  const [state, setState] = useState({ list: null, error: null });
  const [id, setId] = useState('');
  const [missing, setMissing] = useState(false);
  const { busy, failed, send } = useSend(onDone);
  const load = () => {
    setState({ list: null, error: null });
    readBoard().then((d) => setState({ list: (d?.items || []).filter((e) => e.status !== 'cancelled'), more: !!d?.page?.next_cursor, error: null }), (e) => setState({ list: null, error: zoneReadError(e) }));
  };
  useEffect(load, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (state.error) return <Unreadable what="Your engagements" claim={`This is not the same as having none. ${state.error}`} onRetry={load} size="block" />;
  if (!state.list) return <p role="status" className={MUTED}>Loading engagements.</p>;
  if (!state.list.length) return <p className="text-[14px]">No live engagements yet. One starts when a client accepts your proposal.</p>;
  return (
    <form className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); setMissing(!id); if (id) send(() => api.linkSale(uid, { kind, version, engagement_id: Number(id) })); }}>
      <p className={MUTED}>{kind === 'pilot' ? 'Choose the engagement the client accepted for this pilot, after the price was approved. Its invoice is where collected cash is read from.' : `Choose the later engagement the same buyer accepted. The service counts as recurring from that purchase on. It is recorded against v${version} of the comparison.`}</p>
      <OfferField label="Engagement" error={missing ? 'Choose an engagement.' : null}>
        <select className={offerInputClass} value={id} onChange={(e) => setId(e.target.value)}>
          <option value="">Choose one</option>
          {state.list.map((e) => <option key={e.engagement_id} value={e.engagement_id}>{[e.client, e.scope].filter(Boolean).join(' · ') || `Engagement ${e.engagement_id}`}</option>)}
        </select>
      </OfferField>
      {state.more && <p className={MUTED}>Only your most recent engagements are listed.</p>}
      <NotSaved failed={failed} />
      <Buttons busy={busy} failed={failed} label={kind === 'pilot' ? 'Record signed pilot' : 'Record repeat purchase'} onCancel={onCancel} />
    </form>
  );
}

const whole = (v) => (/^\d{1,7}$/.test(v.trim()) ? Number(v) : null);
export function ProgressForm({ api, uid, onDone, onCancel }) {
  const [f, setF] = useState({ delivered: '', measured: '', hours: '', source: '', as_of: '' });
  const [errors, setErrors] = useState({});
  const { busy, failed, send } = useSend(onDone);
  const field = (k, props) => <input className={offerInputClass} value={f[k]} onChange={(e) => { const v = e.target.value; setF((o) => ({ ...o, [k]: v })); }} {...props} />;
  function save(e) {
    e.preventDefault();
    const delivered = whole(f.delivered), measured = whole(f.measured);
    const perCase = /^-?\d{1,6}([.,]\d{1,2})?$/.test(f.hours.trim()) ? Number(f.hours.trim().replace(',', '.')) : null;
    const next = {};
    if (delivered === null) next.delivered = 'Enter a whole number of cases.';
    if (measured === null) next.measured = 'Enter a whole number of cases, or 0.';
    else if (delivered !== null && measured > delivered) next.measured = 'You cannot measure more cases than you delivered.';
    if (measured > 0 && perCase === null) next.hours = 'Enter hours like 4 or 4.5.';
    if (measured === 0 && f.hours.trim()) next.hours = 'Leave this blank until a case is measured.';
    if (!f.source.trim()) next.source = 'Say where the count came from.';
    if (!f.as_of) next.as_of = 'Give the date of the count.';
    setErrors(next);
    if (!Object.keys(next).length) send(() => api.recordProgress(uid, { delivered_cases: delivered, measured_cases: measured, hours_released_per_case: measured ? perCase : null, source: f.source.trim(), as_of: f.as_of }));
  }
  return (
    <form className="space-y-4" onSubmit={save} noValidate>
      <p className={MUTED}>Totals so far, not since the last record. Earlier records are kept.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <OfferField label="Cases delivered" error={errors.delivered}>{field('delivered', { inputMode: 'numeric' })}</OfferField>
        <OfferField label="Cases measured" error={errors.measured}>{field('measured', { inputMode: 'numeric' })}</OfferField>
        <OfferField label="Hours released per case, measured" optional error={errors.hours}>{field('hours')}</OfferField>
        <OfferField label="Date" error={errors.as_of}>{field('as_of', { type: 'date' })}</OfferField>
      </div>
      <OfferField label="Source" error={errors.source}>{field('source', { maxLength: 300, placeholder: 'Client’s time log' })}</OfferField>
      <NotSaved failed={failed} />
      <Buttons busy={busy} failed={failed} label="Save record" onCancel={onCancel} />
    </form>
  );
}
