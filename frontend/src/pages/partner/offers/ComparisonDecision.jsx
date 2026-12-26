/**
 * D10654 part 3 (#10654, QV-05 and QV-14): decide on one version. Ask a named colleague to approve a price inside the
 * room, withdraw the request, answer one made of you, or decline with a reason. A waiting request locks the version.
 */
import React, { useCallback, useEffect, useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { Unreadable, Unrecorded } from '../../../ui/Honesty';
import { parseMinor, toMajorString } from '../../../lib/money.js';
import { OfferField, Pill, SlideOver, offerButtonClass, offerDangerButtonClass, offerGhostButtonClass, offerInputClass } from '../kit';
import { LinkSaleForm, NotSaved, useSend } from './SaleForms';
import { zoneReadError } from './useGuardedWrite';
import { day, eventText, moneyCents, requestIds, roomText } from './qualifyModel';
import { MUTED, Notice, QCard } from './qualifyParts';

export const priceRoom = (v) => (v.evaluation.verdict === 'narrow_scope' ? v.evaluation.narrow.room : v.evaluation.room);

export default function ComparisonDecision({ api, view, onChanged, onRevise, onReload, headingRef }) {
  const { currency: cur, version, state } = view;
  const room = priceRoom(view), latest = version === view.latest_version;
  const [choice, setChoice] = useState(room ? 'request' : 'decline');
  const [price, setPrice] = useState('');
  const [approver, setApprover] = useState('');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState({});
  const [people, setPeople] = useState({ list: null, error: null });
  const [linking, setLinking] = useState(false);
  const blockedId = useId();
  const [idFor] = useState(() => requestIds());
  const { busy, failed, send } = useSend(onChanged);
  const asks = latest && state === 'open' && !!room;
  const loadPeople = useCallback(() => {
    setPeople({ list: null, error: null });
    api.approvers().then((d) => setPeople({ list: d.approvers, error: null }), (e) => setPeople({ list: null, error: zoneReadError(e) }));
  }, [api]);
  useEffect(() => { if (asks) loadPeople(); }, [asks, loadPeople]);

  /** A corrected field stops saying it is wrong; the next press checks it again. */
  const fixed = (key) => setErrors(({ [key]: _gone, ...rest }) => rest);
  const decide = (body) => send(() => { const b = { version, ...body }; return api.decide(view.uid, { ...b, request_id: idFor(b) }); });
  function submit(e) {
    e.preventDefault();
    const next = {};
    if (choice === 'decline') {
      if (!reason.trim()) next.reason = 'Say why you will not quote this.';
      setErrors(next);
      if (!next.reason) decide({ action: 'decline', reason: reason.trim() });
      return;
    }
    const p = parseMinor(price, cur);
    if (!p.ok) next.price = p.message;
    else if (p.minor < room.from_cents || p.minor > room.to_cents) next.price = `Choose a price inside the room, ${roomText(room, cur)}.`;
    if (!approver) next.approver = 'Choose who approves.';
    setErrors(next);
    if (!Object.keys(next).length) decide({ action: 'request', price_cents: p.minor, approver_user_id: Number(approver) });
  }
  const refuse = () => { setErrors(reason.trim() ? {} : { reason: 'Say why, so the firm can revise it.' }); if (reason.trim()) decide({ action: 'refuse', reason: reason.trim() }); };
  const reasonField = (label) => <OfferField label={label} error={errors.reason}><textarea className={offerInputClass} rows={3} maxLength={2000} value={reason} onChange={(e) => { setReason(e.target.value); fixed('reason'); }} /></OfferField>;
  /** A blocked choice stays in the tab order and reads its reason; it just cannot be chosen. */
  const radio = (value, title, says, blocked) => (
    <label className={`flex min-h-[44px] items-start gap-3 rounded-lg border p-3 ${choice === value ? 'border-2 border-amber-700 dark:border-amber-500' : 'border-axal-hairline dark:border-gray-700'}`}>
      <input type="radio" name="qualify-decision" className="mt-1" value={value} checked={choice === value} aria-disabled={blocked || undefined} aria-describedby={blocked ? blockedId : undefined} onChange={() => { if (blocked) return; setChoice(value); setErrors({}); }} />
      <span className="text-[13px]"><b className="block text-[14px]">{title}</b><span id={blocked ? blockedId : undefined}>{says}</span></span>
    </label>
  );
  const revise = latest && <button type="button" className={offerGhostButtonClass} onClick={onRevise}>Revise scope</button>;
  const mine = view.history.filter((e) => e.version === version).reverse();
  const pilot = view.commercial?.version === version ? view.commercial.signed_pilot : null;
  // Every pilot signed on this version: the ones a later pilot replaced, then the one that counts.
  const pilots = [...(view.commercial?.replaced_pilots || []).filter((p) => p.version === version).map((p) => ({ at: p.at, state: 'cancelled' })), ...(pilot ? [pilot] : [])];
  const needsPilot = !view.commercial || view.commercial.signed_pilot.state === 'cancelled';

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <QCard headingRef={headingRef} title={`Decision on v${version}`} data-testid="qualify-decision">
        {!latest && <Notice>v{version} is an earlier version. Decisions are made on v{view.latest_version}.</Notice>}
        {state === 'requested' && (
          <>
            <Notice tone="warn" role="status">Approval requested from <b>{view.approver}</b> at <b>{moneyCents(view.price_cents, cur)}</b> per case. v{version} is locked while it waits. Its inputs and dates are kept as they are.</Notice>
            {view.you_approve && (
              <div className="space-y-3" data-testid="qualify-answer">
                <h4 className="text-[14px] font-bold">This request is for you</h4>
                {reasonField('Reason, if you do not approve')}
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={offerButtonClass} aria-disabled={busy || undefined} onClick={() => { setErrors({}); decide({ action: 'approve' }); }}>Approve {moneyCents(view.price_cents, cur)}</button>
                  <button type="button" className={offerDangerButtonClass} aria-disabled={busy || undefined} onClick={refuse}>Do not approve</button>
                </div>
              </div>
            )}
            {latest && !view.you_approve && <button type="button" className={offerGhostButtonClass} aria-disabled={busy || undefined} onClick={() => decide({ action: 'withdraw' })}>Withdraw request</button>}
          </>
        )}
        {state === 'approved' && <Notice tone="ok" role="status">✓ Approved at <b>{moneyCents(view.price_cents, cur)}</b> per case. This is not the buyer’s acceptance, and nothing has been sent.</Notice>}
        {state === 'refused' && <Notice tone="strong" role="status">Not approved. Revise the scope to ask again.</Notice>}
        {state === 'declined' && <Notice tone="strong" role="status">You declined to quote this version. It stays readable.</Notice>}
        {latest && state === 'open' && (
          <form className="space-y-3" onSubmit={submit} noValidate>
            <fieldset className="space-y-2">
              <legend className="mb-2 text-[14px] font-bold">What do you want to do with v{version}?</legend>
              {radio('request', 'Seek approval', room ? 'Ask a colleague to approve the price before anything reaches the buyer.' : 'Not available: this version has no price that suits both sides.', !room)}
              {radio('decline', 'Decline', 'Record why you will not quote this service. The comparison stays readable.', false)}
            </fieldset>
            {choice === 'request' && room && (
              <>
                <OfferField label={`Proposed price per case (${cur})`} hint={`Inside the room to price, ${roomText(room, cur)}.`} error={errors.price}>
                  <input className={offerInputClass} inputMode="decimal" value={price} placeholder={toMajorString(room.to_cents, cur)} onChange={(e) => { setPrice(e.target.value); fixed('price'); }} />
                </OfferField>
                {people.error ? <Unreadable what="Your colleagues" claim={people.error} onRetry={loadPeople} size="block" />
                  : people.list?.length === 0 ? <Notice tone="strong">Your firm has no other active member, and you cannot approve your own quote. Add a colleague to the firm first.</Notice>
                    : (
                      <OfferField label="Approver" error={errors.approver}>
                        <select className={offerInputClass} value={approver} onChange={(e) => { setApprover(e.target.value); fixed('approver'); }}>
                          <option value="">{people.list ? 'Choose a colleague' : 'Loading'}</option>
                          {(people.list || []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                        </select>
                      </OfferField>
                    )}
              </>
            )}
            {choice === 'decline' && reasonField('Reason')}
            <div className="flex flex-wrap gap-2">
              <button type="submit" className={offerButtonClass} aria-disabled={busy || undefined}>{busy ? 'Saving…' : failed ? 'Retry save' : choice === 'request' ? 'Request approval' : 'Decline to quote'}</button>
              {revise}
            </div>
          </form>
        )}
        {(state === 'refused' || state === 'approved' || state === 'declined') && revise}
        <NotSaved failed={failed} />
        {failed && ['comparison_changed', 'nothing_waiting', 'already_decided', 'version_locked'].includes(failed.code) && <button type="button" className={offerGhostButtonClass} onClick={onReload}>Load the current version</button>}
      </QCard>
      <QCard title="Record of this version" data-testid="qualify-record">
        <ol className="space-y-2 text-[13px]">
          <li><b>v{version} saved</b> <span className={MUTED}>{day(view.saved_at)}{view.saved_by ? ` · ${view.saved_by}` : ''}</span></li>
          {mine.map((e) => (
            <li key={e.uid}><b>{eventText(e)}{e.price_cents != null ? ` · ${moneyCents(e.price_cents, cur)}` : ''}</b> <span className={MUTED}>{day(e.at)} · {e.by}</span>{e.reason && <span className="block">{e.reason}</span>}</li>
          ))}
          <li>Buyer acceptance of v{version} <Unrecorded reason="A buyer’s acceptance cannot be recorded against a comparison yet." reasonVisible /></li>
          {pilots.length ? pilots.map((p, i) => <li key={i}>Signed pilot <b>{day(p.at)}</b>{p.state === 'cancelled' && <> <Pill tone="neutral">Cancelled</Pill></>}</li>) : <li>Signed pilot <Unrecorded /></li>}
        </ol>
        <p className={MUTED}>Approval, buyer acceptance and the signed pilot are separate records. None of them is revenue until Delivery records collected cash.</p>
        {state === 'approved' && needsPilot && <button type="button" className={offerGhostButtonClass} aria-haspopup="dialog" onClick={() => setLinking(true)}>Record the signed pilot</button>}
        {view.commercial && <Link to="/delivery/deliverables" className={offerGhostButtonClass}>See the pilot in Delivery</Link>}
      </QCard>
      <SlideOver open={linking} onClose={() => setLinking(false)} title="Record the signed pilot">
        {linking && <LinkSaleForm api={api} uid={view.uid} version={version} kind="pilot" onCancel={() => setLinking(false)} onDone={(v) => { setLinking(false); onChanged(v); }} />}
      </SlideOver>
    </div>
  );
}
