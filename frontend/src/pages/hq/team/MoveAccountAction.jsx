/**
 * D5044 (#5044) — Move a branch account to another branch (D121, H9), on the shared action state model.
 *
 * `POST /api/admin/branches/:code/accounts/:userId/move` needs a source branch code and a different
 * destination code, each a live binding, plus TOTP and a recent step-up, and a reason, because a
 * move changes which subsidiary earns revenue share. Once the route answers, the hit shows the
 * move's outcome instead of its controls (`../AccountMoveRecovery.jsx`, D5043), so this form is
 * never drawn twice for one account. An answer that never arrived is "unknown": the source may have
 * closed the account, so the form says to check before moving again, and HQ's record of the move
 * (Moves to finish) is where that is checked.
 *
 * D8678 (#8678, HTM03 to HTM03D) — Scope → Review → "Confirm it's you" → Result. The detail says what
 * the move needs and what it does before the fields; Review move opens a dialog that summarises it,
 * and only that dialog's "Move to …" sends. The step-up is raised by `request()` as shipped. The
 * destinations are the branches that answered this search (⚑ Q2 A): one that did not answer is
 * listed, disabled, with why.
 */
import React, { useState } from 'react';
import { api } from '../../../lib/api';
import { useGovernedAction } from './governedAction';
import ActionNotice from './ActionNotice';
import ActionDetail, { ReviewDialog } from './ActionDetail';
import { escapeCloses } from './actionFocus';
import { moveConsequences, movePrereqs, totpSentence } from './actionCopy';

export const MOVE_REASON_MIN = 10;

const FIELD = 'mt-1 block w-full rounded-md border border-axal-hairline bg-white px-2 py-1.5 text-[12.5px] text-axal-ink dark:bg-gray-900 dark:text-gray-100';

export default function MoveAccountAction({ hit, from, destinations, withheld = [], onMoved, onUnanswered, onCancel }) {
  const [to, setTo] = useState(destinations[0] || '');
  const [reason, setReason] = useState('');
  const [review, setReview] = useState(false);
  const who = hit.name || hit.email;
  const move = useGovernedAction(
    (body) => api.hqMoveAccount(from, hit.id, body),
    { fallback: 'The move was refused.', translate: totpSentence, tag: 'hq-team-move', initial: 'open' },
  );
  const reasonOk = reason.trim().length >= MOVE_REASON_MIN;
  const send = async () => {
    setReview(false);
    const out = await move.submit({ destination_code: to, reason: reason.trim() });
    if (out?.ok) onMoved?.(out.res);
    // D11265: HQ kept the move, and its card under Moves to finish is where the source is asked again.
    else if (out?.kind === 'unknown') onUnanswered?.();
  };

  return (
    <ActionDetail
      title={`Move ${who} to another branch`}
      sub={`From ${from} · ${hit.role || 'role not sent'} · active`}
      back={who}
      prereqs={movePrereqs({ from, reasonOk, min: MOVE_REASON_MIN, destinations: destinations.length })}
      consTitle="What the move does"
      cons={moveConsequences({ hit, from })}
      busy={move.busy}
      onClose={onCancel}
      testId="hq-team-move-detail"
    >
      <form
        className="grid gap-3"
        data-testid="hq-team-move"
        data-state={move.state}
        onKeyDown={escapeCloses(move.busy, onCancel)}
        onSubmit={(e) => {
          e.preventDefault();
          if (reasonOk && to && !move.busy && move.state !== 'unknown') setReview(true);
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <fieldset className="min-w-0" disabled={move.busy}>
            <legend className="text-[11.5px] font-semibold text-axal-muted">Destination</legend>
            <div className="mt-1 grid gap-1" role="radiogroup">
              {destinations.map((code) => (
                <label key={code} className="flex min-h-[36px] items-center gap-2 rounded-md border border-axal-hairline px-2 text-[12.5px] text-axal-ink dark:text-gray-100">
                  <input type="radio" name={`move-to-${hit.id}`} value={code} checked={to === code} onChange={() => setTo(code)} />
                  {code}
                </label>
              ))}
              {withheld.map((code) => (
                <label key={code} className="flex min-h-[36px] items-center gap-2 rounded-md border border-dashed border-axal-hairline px-2 text-[12.5px] text-axal-faint" data-testid="hq-team-move-withheld">
                  <input type="radio" disabled name={`move-to-${hit.id}`} value={code} />
                  <span>{code} <span className="block text-[11px]">Did not answer this search, so it is not offered.</span></span>
                </label>
              ))}
            </div>
          </fieldset>
          <label className="text-[11.5px] font-semibold text-axal-muted">
            Reason (at least {MOVE_REASON_MIN} characters)
            <textarea className={FIELD} rows={3} value={reason} disabled={move.busy} placeholder="Why this account moves" onChange={(e) => setReason(e.target.value)} />
            <span className="mt-0.5 block font-normal text-axal-faint">Recorded at HQ with the move.</span>
          </label>
        </div>
        <ActionNotice action={move} prefix="hq-team-move" after={move.state === 'refused' ? 'Nothing was moved.' : undefined} />
        <div className="flex flex-wrap items-center gap-2">
          <button type="submit" disabled={move.busy || move.state === 'unknown' || !reasonOk || !to} data-testid="hq-team-move-review" className="min-h-[36px] rounded-md bg-axal-violet px-3.5 text-[12.5px] font-bold text-white disabled:opacity-50">
            {move.busy ? 'Moving…' : 'Review move'}
          </button>
          <button type="button" onClick={onCancel} disabled={move.busy} className="min-h-[36px] rounded-md px-3 text-[12.5px] font-semibold text-axal-muted hover:text-axal-ink dark:hover:text-gray-100">
            {move.state === 'unknown' ? 'Close' : 'Cancel'}
          </button>
          {!reasonOk && move.state === 'open' ? <span className="text-[11.5px] text-axal-faint">Review opens once the reason is long enough.</span> : null}
        </div>
      </form>
      {review && (
        <ReviewDialog
          title={`Move ${who} from ${from} to ${to}?`}
          rows={[['Person', `${who}${hit.role ? ` · ${hit.role}` : ''}`], ['From', `${from} — closed there`], ['To', `${to} — invited there`], ['Reason', reason.trim()]]}
          notes={[`Records stay on ${from}. Revenue share moves to ${to}’s subsidiary.`, 'If the invitation does not land, the move waits under Moves to finish.']}
          confirmLabel={`Move to ${to}`}
          onBack={() => setReview(false)}
          onConfirm={send}
          testId="hq-team-move-dialog"
        />
      )}
    </ActionDetail>
  );
}
