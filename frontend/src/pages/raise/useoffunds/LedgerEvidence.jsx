/**
 * D5836 part 4 (#5836, Raise v2 RA-42, RA-42 B, RA-45 D): Use as evidence, inside the Reconcile sheet, on D5837's
 * client (`raiseLedgerEvidenceApi`). The founder chooses the claim and the figure is pinned Private; re-review and
 * withdraw act on what is pinned from this line. Sharing beyond Private stays on the evidence item.
 *
 * Opening the sheet writes nothing. Every change opens a dialog first and says what it changes. A refusal shows the
 * Worker's sentence (`userFacingRaiseError`), never a raw error. A founder's refusal draws the button disabled, never
 * hidden, with its sentence; a team member sees the lock box and no button.
 */
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Lightbox } from '../../../ui';
import { raiseLedgerEvidenceApi } from '../../../lib/api/raiseLedgerEvidence.js';
import { raiseEvidenceApi } from '../../../lib/api/raiseEvidence.js';
import { safeRaiseError, userFacingRaiseError } from '../../../lib/raiseErrors.js';
import { ChangeDialog } from '../../cycles/evidence/EvidenceParts.jsx';
import { claimTitle, claimWhere, statedFigure } from '../../cycles/evidence/evidenceView.js';
import { itemHref } from '../../cycles/evidence/evidenceModel.js';
import { exactAmount, FIGURE_WORD, periodLong } from './ledgerModel.js';
import { LOCKED, UNREADABLE, accessOf, claimChoices, pinBody, pinWords, reviewBody, visibilityWord } from './ledgerEvidenceModel.js';

const BTN = 'inline-flex min-h-[34px] items-center justify-center rounded-lg bg-axal-violet px-3 text-[12.5px] font-bold text-white disabled:opacity-50 max-lg:min-h-[44px] dark:bg-violet-400 dark:text-gray-950';
const BTN2 = 'inline-flex min-h-[34px] items-center justify-center rounded-lg border border-axal-hairline bg-white px-3 text-[12.5px] font-bold text-axal-ink hover:bg-axal-ground disabled:opacity-50 max-lg:min-h-[44px] dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800';
const OFF = 'inline-flex min-h-[34px] w-fit cursor-not-allowed items-center justify-center rounded-lg border border-axal-hairline bg-gray-50 px-3 text-[12.5px] font-bold text-axal-muted max-lg:min-h-[44px] dark:border-gray-700 dark:bg-gray-800 dark:text-gray-400';
const MUTED = 'm-0 text-[12.5px] text-axal-muted dark:text-gray-400';
const BOX = 'rounded-lg border border-axal-hairline bg-gray-50 px-3 py-2 text-[12.5px] text-axal-ink dark:border-gray-700 dark:bg-gray-800 dark:text-gray-100';
const FIELD = 'min-h-[44px] w-full rounded-lg border border-axal-hairline bg-white px-3 text-[13px] text-axal-ink sm:min-h-[36px] dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100';
const H3 = 'm-0 text-[11px] font-bold uppercase tracking-[.08em] text-axal-muted dark:text-gray-400';
const REASON_ID = 'ledger-evidence-why';
const scope = 'ledger:evidence';

/** The founder's ledger evidence read: `access` is loading, founder, locked (not the founder) or unreadable. */
export function useLedgerEvidence(projectId, initial = null, api = raiseLedgerEvidenceApi) {
  const [state, setState] = useState(initial ?? { access: 'loading', read: null });
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (initial && round === 0) return undefined;
    let live = true;
    api.read(projectId).then(
      (read) => { if (live) setState({ access: 'founder', read }); },
      (e) => { if (live) setState({ access: accessOf(e), read: null }); },
    );
    return () => { live = false; };
  }, [api, projectId, round, initial]);
  const reload = useCallback(() => setRound((n) => n + 1), []);
  return { ...state, reload };
}

/** The figure in one line: "Revenue 40,950.00 USD, Revision 2, 1–31 Oct 2026". */
export function factLine(option) {
  if (!option) return '';
  const figure = FIGURE_WORD[option.figure] ?? option.line?.label ?? 'The figure';
  return [`${figure} ${exactAmount(option.amount) ?? 'Not recorded'} ${option.currency}`, `Revision ${option.revision}`, periodLong(option.period)].filter(Boolean).join(', ');
}

/**
 * What the sheet's body draws for evidence: the disabled button and its sentence for a founder's refusal, the lock
 * box for a team member, Unreadable with Try again, and the pins made from this line.
 */
export function EvidenceBody({ state, pins, notice = '', onRetry, onWithdraw, onReview, read }) {
  return (
    <div className="flex flex-col gap-3" data-testid="ledger-evidence">
      {notice ? <p role="status" className="m-0 text-[12.5px] font-semibold text-axal-ink dark:text-gray-100" data-testid="ledger-evidence-notice">{notice}</p> : null}
      {state.kind === 'locked' && <div className={BOX} data-testid="ledger-evidence-locked"><span aria-hidden="true">🔒 </span>{LOCKED}</div>}
      {state.kind === 'unreadable' && (
        <div className="flex flex-col gap-2">
          <button type="button" aria-disabled="true" aria-describedby={REASON_ID} className={OFF} onClick={(e) => e.preventDefault()} data-testid="ledger-evidence-off">Use as evidence…</button>
          <div id={REASON_ID} className={BOX} data-testid="ledger-evidence-why">
            {UNREADABLE} <button type="button" className={`${BTN2} ml-1`} onClick={onRetry} data-testid="ledger-evidence-retry">Try again</button>
          </div>
        </div>
      )}
      {state.kind === 'refused' && (
        <div className="flex flex-col gap-2">
          <button type="button" aria-disabled="true" aria-describedby={REASON_ID} className={OFF} onClick={(e) => e.preventDefault()} data-testid="ledger-evidence-off">Use as evidence…</button>
          <div id={REASON_ID} className={BOX} data-testid="ledger-evidence-why" data-code={state.code}><span aria-hidden="true">⊘ </span>{state.reason}</div>
        </div>
      )}
      {pins.length > 0 && (
        <section className="flex flex-col gap-2" aria-label="Pinned from this line" data-testid="ledger-evidence-pins">
          <h3 className={H3}>Pinned from this line</h3>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {pins.map((s) => <Pin key={s.uid} sel={s} read={read} onWithdraw={onWithdraw} onReview={onReview} />)}
          </ul>
        </section>
      )}
    </div>
  );
}

function Pin({ sel, read, onWithdraw, onReview }) {
  const words = pinWords(sel);
  const review = reviewBody(read, sel);
  const current = sel.status === 'current';
  return (
    <li className="flex flex-col gap-1.5 rounded-lg border border-axal-hairline p-3 text-[12.5px] dark:border-gray-800" data-testid="ledger-evidence-pin" data-status={sel.status} data-source={sel.source}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <b className="text-axal-ink dark:text-gray-100">{words.status}: {exactAmount(sel.fact.amount)} {sel.fact.currency}, Revision {sel.fact.revision}</b>
        <span className="text-axal-muted dark:text-gray-400">{sel.item ? visibilityWord(sel.item.visibility) : 'Private'}</span>
      </div>
      <span className="text-axal-muted dark:text-gray-400">{sel.claim ? `Backs “${claimTitle(sel.claim)}”` : 'Backs no claim now'}{words.source ? ` · ${words.source}` : ''}</span>
      {current && (
        <div className="flex flex-wrap gap-2">
          {sel.source === 'corrected' && (review
            ? <button type="button" className={BTN2} onClick={() => onReview(sel, review)} data-testid="ledger-evidence-review">Re-review…</button>
            : <span className="text-axal-muted dark:text-gray-400" data-testid="ledger-evidence-review-off">The latest revision is not readable through your own active connection, so it cannot be re-reviewed here.</span>)}
          {sel.item?.uid ? <Link className="inline-flex min-h-[34px] items-center text-[12.5px] font-semibold text-axal-violet max-lg:min-h-[44px] dark:text-violet-300" to={itemHref(sel.item.uid)}>Share from its evidence item</Link> : null}
          <button type="button" className={BTN2} onClick={() => onWithdraw(sel)} data-testid="ledger-evidence-withdraw">Withdraw…</button>
        </div>
      )}
    </li>
  );
}

/** The venture's claims, read when the founder opens the picker (the founder's evidence read). */
function useClaims(projectId, initial, api) {
  const [claims, setClaims] = useState(initial ?? null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (initial && round === 0) return undefined;
    let live = true;
    setClaims(null);
    api.read(projectId, { limit: 100 }).then(
      (read) => { if (live) setClaims(claimChoices(read)); },
      () => { if (live) setClaims({ ok: false, rows: [] }); },
    );
    return () => { live = false; };
  }, [api, projectId, round, initial]);
  return { claims, retry: () => setRound((n) => n + 1) };
}

/** Choose the claim, then pin: one dialog, the claim never chosen for the founder. */
export function ClaimPicker({ projectId, option, onClose, onPinned, initialClaims = null, evidenceApi = raiseEvidenceApi, api = raiseLedgerEvidenceApi }) {
  const { claims, retry } = useClaims(projectId, initialClaims, evidenceApi);
  const [claimUid, setClaimUid] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const chosen = claims?.ok ? claims.rows.find((c) => c.uid === claimUid) ?? null : null;
  const pin = async () => {
    if (!chosen) return;
    setBusy(true); setError('');
    try { const out = await api.pin(projectId, pinBody(option, chosen.uid)); onPinned(out?.selection ?? null, chosen); }
    catch (e) { setError(userFacingRaiseError(e, { scope, fallback: 'Nothing was pinned. Try again.' })); setBusy(false); }
  };
  return (
    <Lightbox label="Use as evidence" title="Use as evidence" onClose={busy ? () => {} : onClose} width={560} phone="sheet" testId="ledger-evidence-pick"
      footer={(
        <div className="flex justify-end gap-2">
          <button type="button" className={BTN2} onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className={BTN} onClick={pin} disabled={busy || !chosen} data-testid="ledger-evidence-pin-confirm">{busy ? 'Pinning…' : 'Pin, Private'}</button>
        </div>
      )}>
      <div className="flex flex-col gap-3 text-[13px] text-axal-ink dark:text-gray-100">
        <p className="m-0" data-testid="ledger-evidence-fact">{factLine(option)}, from {option.line.label}.</p>
        {claims === null ? <p role="status" className={MUTED}>Reading your claims…</p>
          : !claims.ok ? <p role="alert" className="m-0" data-testid="ledger-evidence-claims-unreadable">Your claims could not be read. Nothing was pinned. <button type="button" className={BTN2} onClick={retry}>Try again</button></p>
            : !claims.rows.length ? <p className="m-0" data-testid="ledger-evidence-no-claims">No claim is recorded for this venture yet. A claim is a figure you state in your Investor narrative, Pitch deck, Use of funds or Fundraising readiness; come back once one states it.</p>
              : (
                <label className="flex flex-col gap-1 text-[12.5px] font-semibold">The claim it backs
                  <select className={FIELD} value={claimUid} onChange={(e) => setClaimUid(e.target.value)} data-testid="ledger-evidence-claim">
                    <option value="">Choose a claim</option>
                    {claims.rows.map((c) => <option key={c.uid} value={c.uid}>{claimTitle(c)}{statedFigure(c) ? `: ${statedFigure(c)}` : ''}{claimWhere(c) ? ` · ${claimWhere(c)}` : ''}</option>)}
                  </select>
                  {claims.more ? <span className={MUTED}>Your 100 most recent claims are listed.</span> : null}
                </label>
              )}
        <p className={MUTED} data-testid="ledger-evidence-private">It is pinned and Private: no investor sees it until you share it from its evidence item. The claim is checked again. Nothing here changes QuickBooks or the plan.</p>
        {error ? <p role="alert" className="m-0 text-[12.5px] text-red-700 dark:text-red-300" data-testid="ledger-evidence-pin-error">{error}</p> : null}
      </div>
    </Lightbox>
  );
}

/** Withdraw and re-review, each through `ChangeDialog`, which says what changes before anything does. */
export function PinDialog({ projectId, dialog, onClose, onDone, api = raiseLedgerEvidenceApi }) {
  const write = async (call) => { try { return await call(); } catch (e) { throw safeRaiseError(userFacingRaiseError(e, { scope, fallback: 'Nothing was saved. Try again.' })); } };
  if (dialog?.kind === 'withdraw') {
    return (
      <ChangeDialog title="Withdraw this figure" confirm="Withdraw" danger testId="ledger-evidence-withdraw-dialog" onClose={onClose}
        onConfirm={async () => { await write(() => api.withdraw(projectId, dialog.sel.uid)); onDone('Withdrawn. It is Private, unpinned and no longer backs its claim.'); }}
        says="The figure is unpinned, made Private and removed from its claim, which is checked again. Anyone it was shared with no longer sees it. It cannot be pinned again from this selection." />
    );
  }
  if (dialog?.kind === 'review') {
    return (
      <ChangeDialog title="Re-review on the latest revision" confirm="Pin the latest, Private" testId="ledger-evidence-review-dialog" onClose={onClose}
        onConfirm={async () => { await write(() => api.review(projectId, dialog.sel.uid, dialog.review.body)); onDone('Re-reviewed. The latest revision’s figure backs the same claim, Private. Share it again when you choose to.'); }}
        says={`${factLine(dialog.review.option)} replaces the pinned ${exactAmount(dialog.sel.fact.amount)} ${dialog.sel.fact.currency} (Revision ${dialog.sel.fact.revision}) as a new Private item for the same claim. The old figure is unpinned and Private. Nothing is shared until you share the new one.`} />
    );
  }
  return null;
}
