/**
 * D4819-p74 (#5026): L74 to L80 — the HQ offers page's current term strip, the Next-term changes section, the
 * schedule sheet (L75) and the cancel sheet (L76), over `packageLifecycleApi`. Super Admin only (the Worker refuses
 * anyone else). Scheduling accepts nothing; a Due row's one primary opens the existing L32 review.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import Sheet from '../../../ui/Sheet';
import { money, priceText, reviewedPrice, grantDatesPrograms, GRANT_DATES_NOTE, validReason } from './packageOfferModel';
import {
  STATUS_WORDS, STATUS_GLYPHS, KIND_WORDS, RULE_WORDS, NOT_ACCEPTED_WORDS, newestFirst, holdsPlace, differenceWords,
  refusalWords, isRefusal, scheduleOperation, loadScheduleOp, saveScheduleOp, openItemsWords, dependentsSummary,
  indexWords, movementWords, programWords, nextDay,
} from './packageChangeModel';

const CARD = 'min-w-0 space-y-3 rounded-xl border border-gray-200 bg-white p-4 text-sm dark:border-gray-800 dark:bg-gray-900 dark:text-gray-100';
const ROW = 'min-w-0 space-y-1.5 rounded-lg border border-gray-200 p-3 dark:border-gray-700';
const BTN = 'min-h-[44px] cursor-pointer rounded-md border border-gray-300 px-3 py-2 text-sm focus-visible:outline focus-visible:outline-2 disabled:cursor-default disabled:opacity-50 dark:border-gray-700';
const INPUT = 'min-h-[44px] w-full rounded-md border border-gray-300 bg-white px-3 py-2 dark:border-gray-700 dark:bg-gray-950';
const MUTED = 'text-gray-600 dark:text-gray-400';
const PILL = 'inline-flex items-center gap-1 rounded-full border border-gray-300 px-2 py-0.5 text-xs font-semibold dark:border-gray-600';

export const Rule = () => <p className={`rounded-md border border-dashed border-gray-300 px-3 py-2 dark:border-gray-700 ${MUTED}`} data-testid="next-term-rule">⏵ {RULE_WORDS} <span className="text-xs">(owner rule, D5025-p2)</span></p>;
const StatusWord = ({ status }) => <span className={PILL} data-status={status}>{STATUS_GLYPHS[status] || '?'} {STATUS_WORDS[status] || 'Unknown'}</span>;
const KindWord = ({ kind }) => <span className={PILL}>{KIND_WORDS[kind] || 'Not recorded'}</span>;
const offerName = (offers, uid) => { const o = (offers || []).find(x => x.uid === uid); return o ? `${o.package_name} v${o.package_version}` : `Offer ${uid}`; };

/** L74: the accepted term in force today, read from package-terms. */
export function CurrentTermStrip({ terms, term, onRetry }) {
  if (terms === undefined) return <p role="status" className={MUTED}>Reading the current term…</p>;
  if (terms === null) return <div role="alert" data-testid="current-term-unreadable"><p><b>Unreadable.</b> The current term could not be read. It is not known to be absent.</p><button type="button" className={BTN} onClick={onRetry}>Try again</button></div>;
  if (!term) return <p data-testid="current-term-none">No accepted package term is in force today. A first offer is accepted directly in its review, not scheduled.</p>;
  return <div className={ROW} data-testid="current-term"><p className={`text-xs font-semibold uppercase ${MUTED}`}>Current term</p><p className="font-bold">{term.package_name} v{term.package_version}</p><p>{term.starts_on} – {term.ends_on} · {money(term.accepted_annual_fee_cents, term.currency)} / year · {term.state === 'renewal_pending' ? 'Renewal pending' : 'Active'}</p></div>;
}

function ChangeRow({ row, offers, onCancel, onReviewAccept, blocked }) {
  const to = (offers || []).find(o => o.uid === row.to_offer_uid);
  return <li className={ROW} data-testid={`next-term-change-${row.uid}`}>
    <p className="flex flex-wrap items-center gap-2"><StatusWord status={row.status} /><KindWord kind={row.kind} /></p>
    <p className="font-semibold">{offerName(offers, row.from_offer_uid)} → {offerName(offers, row.to_offer_uid)}</p>
    <p>Takes effect {row.effective_on}</p>
    <p>{money(row.old_annual_fee_cents, row.old_currency)} → {money(row.new_annual_fee_cents, row.new_currency)} per year · difference {differenceWords(row.old_annual_fee_cents, row.old_currency, row.new_annual_fee_cents, row.new_currency)}</p>
    <p>“{row.reason}”</p>
    <p className={MUTED}>Scheduled by account {row.created_by ?? 'Not recorded'} · {row.created_at}</p>
    {row.status === 'cancelled' && <p className={MUTED}>Cancelled by account {row.cancelled_by ?? 'Not recorded'} · {row.cancelled_at || 'Not recorded'} · “{row.cancel_reason || 'Not recorded'}”</p>}
    {row.status === 'lapsed' && <p data-testid="next-term-lapsed-note">Its offer was declined, expired or superseded, but this schedule still holds the current term’s one live place. Cancel it before scheduling another.</p>}
    {holdsPlace(row) && <div className="flex flex-wrap gap-2">
      {row.status === 'due' && (to ? <button type="button" className={BTN} disabled={blocked} onClick={() => onReviewAccept(to)}>Review and accept</button> : <p>The offer is not in the latest 100 offers read above, so its review cannot open here.</p>)}
      <button type="button" className={BTN} disabled={blocked} onClick={() => onCancel(row)}>Cancel schedule…</button>
    </div>}
  </li>;
}

/**
 * L74 / L77 / L78: the Next-term changes section. `changes` is undefined while reading, null when unreadable
 * (never an empty list), or the rows. `pendingOp` is a schedule whose outcome is not yet confirmed.
 */
export function NextTermChangesSection({ changes, refused, term, offers, notice, pendingOp, busy, onRetry, onRetryPending, onCancel, onReviewAccept }) {
  const rows = Array.isArray(changes) ? newestFirst(changes) : [];
  const due = rows.filter(r => r.status === 'due');
  return <section className={CARD} aria-labelledby="next-term-changes-h" data-testid="next-term-changes">
    <h2 id="next-term-changes-h" className="text-base font-bold">Next-term changes</h2>
    <p>A schedule records HQ’s decision that an offered package takes over the day after the current term ends. It accepts nothing and changes no grant.</p>
    <Rule />
    <p role="status" aria-live="polite" data-testid="next-term-notice">{notice || ''}</p>
    {pendingOp && <div role="alert" data-testid="next-term-unknown"><p><b>Outcome unknown.</b> We couldn’t confirm whether the schedule for {pendingOp.offer_name || `offer ${pendingOp.offer}`} was saved. Retry sends the same request with the same key, so it can never schedule twice; a saved one comes back as “Already recorded”. The operation is kept in this tab until confirmed.</p>
      <div className="flex flex-wrap gap-2"><button type="button" className={BTN} disabled={busy} onClick={onRetryPending}>Retry the same request</button><button type="button" className={BTN} disabled={busy} onClick={onRetry}>Re-read the list</button></div></div>}
    {changes === undefined ? <p role="status" aria-live="polite">Reading schedules…</p>
      : changes === null ? <div role="alert" data-testid="next-term-unreadable">{refused ? <p><b>Refused.</b> {refused}</p> : <><p><b>Unreadable.</b> Next-term changes could not be read.</p><p>The offers above are still readable. This is not an empty list.</p><button type="button" className={BTN} onClick={onRetry}>Try again</button></>}</div>
        : !rows.length ? <div data-testid="next-term-empty"><p className="font-semibold">No next-term change scheduled</p><p>The list was read and is empty. To schedule one, use “Schedule for next term…” on an offered card{term ? ` that starts on ${nextDay(term.ends_on)}` : ''}.</p></div>
          : <>
            {due.map(r => <div key={`due-${r.uid}`} role="status" data-testid="next-term-due" className="rounded-md border border-amber-300 p-3 dark:border-amber-700"><p className="font-semibold">! A scheduled change is due.</p><p>{offerName(offers, r.to_offer_uid)} is still offered and its term starts {r.effective_on}. Accept it in the review; scheduling did not accept it.</p></div>)}
            <ul className="space-y-2" aria-label="Next-term changes, newest first">{rows.map(r => <ChangeRow key={r.uid} row={r} offers={offers} onCancel={onCancel} onReviewAccept={onReviewAccept} blocked={busy || !!pendingOp} />)}</ul>
            <p className={`text-xs ${MUTED}`}>Newest first. Applied, Due and Lapsed are read from the offer, not stored. Who scheduled is the account the list returns.</p>
          </>}
  </section>;
}

const Block = ({ n, title, children }) => <section className="space-y-2"><h3 className="font-bold">{n} · {title}</h3>{children}</section>;
const Programs = ({ label, items, testId }) => <div data-testid={testId}><p className="font-semibold">{label} · {items.length}</p>{items.length ? <ul className="list-disc pl-5">{items.map(k => <li key={k}>{programWords(k)}</li>)}</ul> : <p className={MUTED}>None · read, empty</p>}</div>;

function OpenItems({ dep }) {
  const summary = dependentsSummary(dep);
  return <div className="space-y-2" data-testid="schedule-open-items">
    <p className={MUTED}>Holders read: {dep?.holders?.scope || 'Not recorded'}{Array.isArray(dep?.holders?.user_ids) && dep.holders.user_ids.length ? ` (accounts ${dep.holders.user_ids.join(', ')})` : ''}.</p>
    {summary && <p className="font-semibold">{summary}</p>}
    <ul className="space-y-1.5">{(dep?.programs || []).map(p => { const w = openItemsWords(p); return <li key={p.program_key} className={ROW} data-tone={w.tone}><p className="font-semibold">{programWords(p.program_key)} · {w.label}</p>{w.refs?.length ? <p className="font-mono text-xs">{w.refs.join(' · ')}{w.more ? ` · +${w.more} more` : ''}</p> : null}{w.reason && <p className={MUTED}>{w.reason}</p>}</li>; })}</ul>
    <p className={MUTED}>Read only. Ending a program does not close, end or move any of these items.</p>
  </div>;
}

/** L75: the schedule sheet for one offered card. The reason survives every refusal and failure. */
export function ScheduleSheet({ licenceUid, offer, api, busy, error, onClose, onSchedule }) {
  const [review, setReview] = useState(undefined), [grants, setGrants] = useState(undefined), [reason, setReason] = useState(''), [round, setRound] = useState(0);
  const alertRef = useRef(null);
  useEffect(() => {
    let live = true;
    setReview(undefined); setGrants(undefined);
    api.lifecycle.changeReview(licenceUid, offer.uid).then(r => { if (live) setReview(r); }).catch(e => { if (live) setReview({ failed: true, refused: isRefusal(e) ? refusalWords(e) : null }); });
    const price = reviewedPrice(offer, priceText(offer.recommended_annual_fee_cents, offer.currency), '');
    (price && api.review ? api.review(licenceUid, offer.uid, price) : Promise.reject(new Error('no price'))).then(r => { if (live) setGrants(grantDatesPrograms(r?.conflicts)); }).catch(() => { if (live) setGrants(null); });
    return () => { live = false; };
  }, [api, licenceUid, offer, round]);
  useEffect(() => { if (error) alertRef.current?.focus?.(); }, [error]);
  const ready = review && !review.failed && review.current_term && review.kind;
  const p = review?.price;
  const footer = <div className="flex flex-wrap justify-end gap-2"><button type="button" className={BTN} disabled={busy} onClick={onClose}>Cancel</button><button type="button" className={BTN} disabled={busy || !ready || !validReason(reason)} onClick={() => onSchedule(scheduleOperation(offer, reason))}>{busy ? 'Scheduling…' : 'Schedule change'}</button></div>;
  return <Sheet label="Schedule next-term change" title={ready ? `${KIND_WORDS[review.kind]} to ${offer.package_name} v${offer.package_version}` : `Schedule ${offer.package_name} v${offer.package_version}`} width={640} onClose={() => !busy && onClose()} footer={footer}>
    <div className="space-y-4 p-5 text-sm" data-testid="schedule-sheet">
      {review === undefined ? <p role="status" aria-live="polite">Reading the change review…</p>
        : review.failed ? <div role="alert" data-testid="schedule-review-unreadable">{review.refused ? <p><b>Refused.</b> {review.refused}</p> : <><p><b>Unreadable.</b> The change review could not be read.</p><p>Kind, programs and fees are unknown, so nothing can be scheduled yet.</p><button type="button" className={BTN} onClick={() => setRound(n => n + 1)}>Try again</button></>}</div>
          : !review.current_term ? <p role="alert">{review.reason || 'This licence has no accepted term to change.'} Accept the first offer directly in its review.</p>
            : <>
              <p>Takes effect on <b>{review.effective?.proposal_starts_on || offer.starts_on}</b>, the day after the current term ends.</p>
              <Block n="1" title="Current term and offer">
                <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                  <div className={ROW}><p className={`text-xs font-semibold uppercase ${MUTED}`}>Current term</p><p className="font-semibold">{review.current_term.package_name} v{review.current_term.package_version}</p><p>{review.current_term.starts_on} – {review.current_term.ends_on}</p><p>Accepted fee {money(p?.old_accepted_annual_fee_cents, review.current_term.currency)} / year</p><p>Country index {indexWords(review.country_index?.old_ppm)}</p></div>
                  <div className={ROW}><p className={`text-xs font-semibold uppercase ${MUTED}`}>Offer · offered</p><p className="font-semibold">{review.proposal?.package_name} v{review.proposal?.package_version}</p><p>{review.proposal?.starts_on} – {review.proposal?.ends_on}</p><p>{p?.new_is === 'accepted' ? 'Accepted' : 'Offered'} fee {money(p?.new_annual_fee_cents, review.proposal?.currency)} / year{p?.new_is === 'recommended' ? ' (recommended)' : ''}</p><p>Country index {indexWords(review.country_index?.new_ppm)} · movement {movementWords(review.country_index?.movement_ppm)}</p></div>
                </div>
                <p data-testid="schedule-difference"><b>Difference</b> {p?.currency_changes ? 'Different currencies · not compared' : p?.difference_cents == null ? 'Not recorded' : differenceWords(p.old_accepted_annual_fee_cents, review.current_term.currency, p.new_annual_fee_cents, review.proposal?.currency)}{p?.currency_changes ? '' : ` ${review.current_term.currency} per year`}</p>
              </Block>
              <Block n="2" title="Programs">
                <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                  <Programs label="= Held in both" items={review.programs?.held || []} testId="programs-held" />
                  <Programs label="+ Added" items={review.programs?.added || []} testId="programs-added" />
                  <Programs label="− Ending" items={review.programs?.ending || []} testId="programs-ending" />
                  <Programs label="⊕ Standalone, becoming bundled" items={review.programs?.standalone_becoming_bundled || []} testId="programs-bundled" />
                </div>
              </Block>
              <Rule />
              {review.ending_dependents ? <Block n="3" title="Open items of the ending programs"><OpenItems dep={review.ending_dependents} /></Block>
                : <p className={MUTED}>{KIND_WORDS[review.kind]} ends no program, so there are no open items to read.</p>}
              <Block n="4" title="Kept grants that do not cover the new term">
                {grants === undefined ? <p role="status">Reading the offer review…</p>
                  : grants === null ? <p role="alert" data-testid="schedule-grants-unreadable"><b>Unreadable.</b> The offer review could not be read, so kept grants that need a longer end date are not known. Scheduling does not depend on it; acceptance does.</p>
                    : grants.length ? <div role="note" data-testid="schedule-grants" className="space-y-2 rounded-md border border-amber-300 p-3 dark:border-amber-700"><p className="font-semibold">Grant end dates to extend: {grants.map(programWords).join(', ')}</p><p>{GRANT_DATES_NOTE}</p><Link className={BTN} to={`/admin/licences/programs/studio/${encodeURIComponent(licenceUid)}`}>Open Program Grants for this licence</Link></div>
                      : <p data-testid="schedule-grants-none">No kept grant needs a longer end date in this read.</p>}
              </Block>
              <div className="rounded-md border border-gray-300 p-3 dark:border-gray-700"><p className="font-semibold">i · {NOT_ACCEPTED_WORDS}</p><p>On or after {review.effective?.proposal_starts_on || offer.starts_on}, accept it in the review.</p></div>
            </>}
      {review !== undefined && <Block n={ready ? '5' : '·'} title="Reason">
        <label className="block">Reason · required, 10–500 characters<textarea className={INPUT} value={reason} maxLength={500} disabled={busy} onChange={e => setReason(e.target.value)} placeholder="Why is HQ scheduling this change?" /></label>
        <p className={`text-xs ${MUTED}`}>{reason.trim().length} / 500</p>
      </Block>}
      {error && <p role="alert" tabIndex={-1} ref={alertRef} data-testid="schedule-error">{error}</p>}
    </div>
  </Sheet>;
}

/** L76: cancel a schedule — the schedule's facts, what cancelling does, and a required reason. */
export function CancelSheet({ row, offers, busy, error, onClose, onConfirm }) {
  const [reason, setReason] = useState('');
  const alertRef = useRef(null);
  useEffect(() => { if (error) alertRef.current?.focus?.(); }, [error]);
  const toName = offerName(offers, row.to_offer_uid);
  const footer = <div className="flex flex-wrap justify-end gap-2"><button type="button" className={BTN} disabled={busy} onClick={onClose}>Back</button><button type="button" className={BTN} disabled={busy || !validReason(reason)} onClick={() => onConfirm(reason.trim())}>{busy ? 'Cancelling…' : 'Cancel schedule'}</button></div>;
  return <Sheet label="Cancel a scheduled change" title={`Cancel the scheduled ${(KIND_WORDS[row.kind] || 'change').toLowerCase()} to ${toName}`} width={560} onClose={() => !busy && onClose()} footer={footer}>
    <div className="space-y-4 p-5 text-sm" data-testid="cancel-sheet">
      <Block n="1" title="The schedule">
        <p className="flex flex-wrap gap-2"><StatusWord status={row.status} /><KindWord kind={row.kind} /></p>
        <p>{offerName(offers, row.from_offer_uid)} → {toName}</p><p>Takes effect {row.effective_on}</p>
        <p>{money(row.old_annual_fee_cents, row.old_currency)} → {money(row.new_annual_fee_cents, row.new_currency)} per year</p>
        <p>“{row.reason}”</p><p className={MUTED}>Scheduled by account {row.created_by ?? 'Not recorded'} · {row.created_at}</p>
      </Block>
      <Block n="2" title="What cancelling does">
        <ul className="list-disc space-y-1 pl-5">
          <li>The {toName} offer stays offered. Decline, expire or supersede it separately if HQ no longer wants it.</li>
          <li>The row stays in the list as Cancelled, with who cancelled, when and your reason. Nothing is deleted.</li>
          <li>The current term frees its one live place, so another offer can be scheduled for {row.effective_on}.</li>
        </ul>
      </Block>
      <Block n="3" title="Reason"><label className="block">Reason · required, 10–500 characters<textarea className={INPUT} value={reason} maxLength={500} disabled={busy} onChange={e => setReason(e.target.value)} /></label><p className={`text-xs ${MUTED}`}>{reason.trim().length} / 500</p></Block>
      {error && <p role="alert" tabIndex={-1} ref={alertRef} data-testid="cancel-error">{error}</p>}
    </div>
  </Sheet>;
}

/**
 * The page-level state for L74 to L78: the term and change reads, the one kept schedule operation, and the two
 * sheets. Returned to `LicencePackageOffers`, which draws the strip, the card buttons and the section.
 */
export function usePackageChanges({ api, licenceUid, actorId, storage, offers }) {
  const lifecycle = api?.lifecycle || null;
  const opKey = `studioos:package-change:${actorId}:${licenceUid}`;
  const [terms, setTerms] = useState(undefined), [changes, setChanges] = useState(undefined), [refused, setRefused] = useState('');
  const [round, setRound] = useState(0), [notice, setNotice] = useState(''), [busy, setBusy] = useState(false);
  const [pendingOp, setPendingOp] = useState(() => loadScheduleOp(storage, opKey));
  const [scheduling, setScheduling] = useState(null), [scheduleError, setScheduleError] = useState('');
  const [cancelling, setCancelling] = useState(null), [cancelError, setCancelError] = useState('');
  const alive = useRef(true), locked = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    if (!lifecycle) return undefined;
    let live = true;
    setChanges(undefined); setRefused('');
    lifecycle.terms(licenceUid).then(r => { if (live) setTerms(r.items || []); }).catch(() => { if (live) setTerms(null); });
    lifecycle.changes(licenceUid).then(r => { if (live) setChanges(r.items || []); }).catch(e => { if (live) { setChanges(null); setRefused(e?.status === 403 ? refusalWords(e) : ''); } });
    return () => { live = false; };
  }, [lifecycle, licenceUid, round]);
  const reload = () => setRound(n => n + 1);
  const keep = op => { setPendingOp(op); saveScheduleOp(storage, opKey, op); };

  async function sendSchedule(op) {
    if (!op || locked.current) return;
    locked.current = true; setBusy(true); setScheduleError(''); setNotice(''); keep(op);
    try {
      const r = await lifecycle.scheduleChange(licenceUid, op.offer, op.body);
      saveScheduleOp(storage, opKey, null);
      if (!alive.current) return;
      setPendingOp(null); setScheduling(null);
      const c = r?.change;
      setNotice(r?.replayed ? 'Already recorded; nothing new was written. This is the schedule your first press saved.'
        : `${KIND_WORDS[c?.kind] || 'Change'} to ${op.offer_name || 'the offer'} scheduled for ${c?.effective_on || 'the next term'}. The offer is still offered; accept it in the review on or after that day.`);
      reload();
    } catch (e) {
      if (!alive.current) return;
      if (isRefusal(e)) { keep(null); setScheduleError(`Refused. ${refusalWords(e)} Your reason is kept.`); }
      else { setScheduling(null); setNotice(''); }
    } finally { locked.current = false; if (alive.current) setBusy(false); }
  }
  async function sendCancel(row, reason) {
    if (locked.current) return;
    locked.current = true; setBusy(true); setCancelError(''); setNotice('');
    const toName = (offers || []).find(o => o.uid === row.to_offer_uid)?.package_name || 'The offer';
    try {
      await lifecycle.cancelChange(licenceUid, row.uid, { reason });
      if (!alive.current) return;
      setCancelling(null); setNotice(`Schedule cancelled. ${toName} stays offered. Recorded with your account, the time and your reason.`); reload();
    } catch (e) {
      if (!alive.current) return;
      if (isRefusal(e)) { setCancelError(`Refused. ${refusalWords(e)} Your reason is kept.`); return; }
      // Cancel has no key: an unknown outcome re-reads the list and reports what it shows.
      try {
        const r = await lifecycle.changes(licenceUid);
        if (!alive.current) return;
        const now = (r.items || []).find(x => x.uid === row.uid);
        setChanges(r.items || []);
        if (now?.status === 'cancelled') { setCancelling(null); setNotice(`Schedule cancelled (confirmed by reading the list again). ${toName} stays offered.`); }
        else setCancelError('We couldn’t confirm the cancel. The list was read again and still shows this schedule; you may try again.');
      } catch { if (alive.current) setCancelError('We couldn’t confirm the cancel, and the list could not be read again. Read the list before trying again.'); }
    } finally { locked.current = false; if (alive.current) setBusy(false); }
  }
  return {
    enabled: !!lifecycle, terms, changes, refused, notice, busy, pendingOp, reload,
    scheduling, scheduleError, openSchedule: offer => { setScheduleError(''); setScheduling(offer); }, closeSchedule: () => setScheduling(null), sendSchedule,
    retryPending: () => sendSchedule(pendingOp),
    cancelling, cancelError, openCancel: row => { setCancelError(''); setCancelling(row); }, closeCancel: () => setCancelling(null), sendCancel,
  };
}

/** Exported for the offers page: the sheet pair, drawn once. */
export function ChangeSheets({ s, licenceUid, api, offers }) {
  return <>
    {s.scheduling && <ScheduleSheet licenceUid={licenceUid} offer={s.scheduling} api={api} busy={s.busy} error={s.scheduleError} onClose={s.closeSchedule} onSchedule={s.sendSchedule} />}
    {s.cancelling && <CancelSheet row={s.cancelling} offers={offers} busy={s.busy} error={s.cancelError} onClose={s.closeCancel} onConfirm={reason => s.sendCancel(s.cancelling, reason)} />}
  </>;
}
